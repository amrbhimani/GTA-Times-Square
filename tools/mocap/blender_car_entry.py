"""Author GTA-style car entry, console-shift, and exit animations in Blender 5.3.

Builds the exact 22-bone game skeleton (src/characters/rig.js) inside Blender with
2-bone IK limbs and pole targets alongside a reference vehicle rig, authors Bezier
keyframed clips at 60 fps, evaluates the full depsgraph pose at every frame, and
exports compact Int16/base64 tracks to src/characters/mocap/car_clips.json.

Run via:
  blender -b --factory-startup --python tools/mocap/blender_car_entry.py
Optional preview render (saves PNG contact sheets to scratch or --out):
  blender -b --factory-startup --python tools/mocap/blender_car_entry.py -- --out <dir>
"""
import bpy
import sys
import os
import json
import math
import base64
import struct
from mathutils import Vector, Matrix, Quaternion, Euler

FPS = 60

# Exact 22-bone skeleton from src/characters/rig.js (Three.js: +X left, +Y up, +Z forward)
BONE_DEFS = [
    ("hips", None, 0.0, 0.98, 0.0),
    ("spine1", "hips", 0.0, 1.07, -0.008),
    ("spine2", "spine1", 0.0, 1.20, -0.012),
    ("spine3", "spine2", 0.0, 1.34, -0.018),
    ("neck", "spine3", 0.0, 1.495, -0.018),
    ("head", "neck", 0.0, 1.585, -0.005),
    ("clavL", "spine3", 0.03, 1.455, -0.01),
    ("upperarmL", "clavL", 0.19, 1.445, -0.02),
    ("forearmL", "upperarmL", 0.212, 1.155, -0.025),
    ("handL", "forearmL", 0.228, 0.895, 0.0),
    ("thighL", "hips", 0.092, 0.93, 0.0),
    ("shinL", "thighL", 0.098, 0.50, 0.004),
    ("footL", "shinL", 0.10, 0.085, -0.012),
    ("toeL", "footL", 0.104, 0.03, 0.115),
    ("clavR", "spine3", -0.03, 1.455, -0.01),
    ("upperarmR", "clavR", -0.19, 1.445, -0.02),
    ("forearmR", "upperarmR", -0.212, 1.155, -0.025),
    ("handR", "forearmR", -0.228, 0.895, 0.0),
    ("thighR", "hips", -0.092, 0.93, 0.0),
    ("shinR", "thighR", -0.098, 0.50, 0.004),
    ("footR", "shinR", -0.10, 0.085, -0.012),
    ("toeR", "footR", -0.104, 0.03, 0.115),
]
BONE_NAMES = [b[0] for b in BONE_DEFS]
BONE_PARENT = {b[0]: b[1] for b in BONE_DEFS}
BONE_REST_THREE = {b[0]: Vector((b[2], b[3], b[4])) for b in BONE_DEFS}

# Pure proper rotation (det = +1) mapping Three.js (+X left, +Y up, +Z fwd) -> Blender (+X, -Z, +Y)
M_T2B = Matrix(((1.0, 0.0, 0.0), (0.0, 0.0, -1.0), (0.0, 1.0, 0.0)))
M_B2T = M_T2B.transposed()


def t2b(v):
    """Convert Three.js (x, y, z) vector to Blender (x, -z, y)."""
    return Vector((v[0], -v[2], v[1]))


def b2t(v):
    """Convert Blender (bx, by, bz) vector to Three.js (bx, bz, -by)."""
    return Vector((v[0], v[2], -v[1]))


# Reference sedan geometry in Three.js car frame (metres, +X left, +Y up, +Z forward)
CAR = {
    "W2": 0.95,
    "zRear": -0.03,
    "zHinge": 1.04,
    "xHinge": 0.92,
    "doorLen": 1.07,
    "seatX": 0.38,
    "seatZ": -0.08,
    "sillY": 0.35,
    "floorY": 0.15,
    "roofY": 1.38,
    "handle": (0.96, 0.82, 0.13),
    "pull": (0.85, 0.72, 0.35),
    "wheel": (0.38, 0.90, 0.34),
    "aPillar": (0.58, 0.98, 0.38),
    "doorMax": 1.12,
}


def door_world_pt(side, local_pt, door_frac):
    """Compute handle/pull/edge point in Three.js car frame for normalized door open fraction."""
    sg = 1.0 if side == "L" else -1.0
    ang = max(0.0, min(1.0, door_frac)) * CAR["doorMax"]
    # vehicle.js doorRot: { x: 0, y: -sg * ang }
    ry = -sg * ang
    c, s = math.cos(ry), math.sin(ry)
    xh = sg * CAR["xHinge"]
    zh = CAR["zHinge"]
    dx = sg * local_pt[0] - xh
    dz = local_pt[2] - zh
    return (
        xh + dx * c + dz * s,
        local_pt[1],
        zh - dx * s + dz * c,
    )


def clear_scene():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for col in (bpy.data.meshes, bpy.data.armatures, bpy.data.actions):
        for item in list(col):
            col.remove(item)


def build_rig():
    """Create the 22-bone armature + IK targets/poles in Blender."""
    arm_data = bpy.data.armatures.new("GameRig")
    arm_obj = bpy.data.objects.new("GameRig", arm_data)
    bpy.context.scene.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    children = {n: [] for n in BONE_NAMES}
    for n, p, *_ in BONE_DEFS:
        if p:
            children[p].append(n)

    eb = arm_data.edit_bones
    for name, parent, x, y, z in BONE_DEFS:
        b = eb.new(name)
        head = t2b((x, y, z))
        b.head = head
        if name == "hips":
            b.tail = head + t2b((0.0, 0.09, 0.0))
        elif name == "head":
            b.tail = head + t2b((0.0, 0.16, 0.0))
        elif name.startswith("toe"):
            b.tail = head + t2b((0.0, 0.0, 0.08))
        elif name.startswith("hand"):
            b.tail = head + t2b((0.0, -0.10, 0.0))
        elif children[name]:
            # Point primary spine/limb chain toward its main child
            c_name = children[name][0]
            if name == "spine3":
                c_name = "neck"
            tail = t2b(BONE_REST_THREE[c_name])
            if (tail - head).length < 1e-4:
                tail = head + t2b((0.0, 0.05, 0.0))
            b.tail = tail
        else:
            b.tail = head + t2b((0.0, 0.05, 0.0))
        b.use_connect = False
        if parent:
            b.parent = eb[parent]

    # Add helper IK target & pole bones with identity orientation (head -> +Y, roll = 0)
    # so pose_bone.location equals world-space displacement directly.
    ik_defs = [
        ("IK_footL", t2b((0.10, 0.085, -0.012))),
        ("IK_footR", t2b((-0.10, 0.085, -0.012))),
        ("POLE_kneeL", t2b((0.14, 0.50, 0.55))),
        ("POLE_kneeR", t2b((-0.14, 0.50, 0.55))),
        ("IK_handL", t2b((0.228, 0.895, 0.0))),
        ("IK_handR", t2b((-0.228, 0.895, 0.0))),
        ("POLE_elbowL", t2b((0.38, 1.15, -0.45))),
        ("POLE_elbowR", t2b((-0.38, 1.15, -0.45))),
    ]
    for name, head in ik_defs:
        b = eb.new(name)
        b.head = head
        b.tail = head + Vector((0.0, 0.1, 0.0))
        b.roll = 0.0
        b.use_deform = False

    bpy.ops.object.mode_set(mode="POSE")

    # Configure rotation mode and 2-bone IK constraints
    for pb in arm_obj.pose.bones:
        pb.rotation_mode = "XYZ"

    def add_ik(bone_name, target_sub, pole_sub, pole_angle_deg, chain_len=2):
        pb = arm_obj.pose.bones[bone_name]
        c = pb.constraints.new("IK")
        c.target = arm_obj
        c.subtarget = target_sub
        c.pole_target = arm_obj
        c.pole_subtarget = pole_sub
        c.pole_angle = math.radians(pole_angle_deg)
        c.chain_count = chain_len
        c.use_stretch = False
        return c

    ik_constraints = {
        "footL": add_ik("shinL", "IK_footL", "POLE_kneeL", -90.0),
        "footR": add_ik("shinR", "IK_footR", "POLE_kneeR", -90.0),
        "handL": add_ik("forearmL", "IK_handL", "POLE_elbowL", 90.0),
        "handR": add_ik("forearmR", "IK_handR", "POLE_elbowR", 90.0),
    }

    # Record rest matrices in Blender for exact delta-rotation export
    rest_mats = {n: arm_obj.data.bones[n].matrix_local.to_3x3().copy() for n in BONE_NAMES}
    return arm_obj, rest_mats, ik_constraints


def build_proxy_car():
    """Create a minimal reference car proxy (for optional Blender viewport renders)."""
    col = bpy.context.scene.collection
    objs = []

    def add_box(name, center_t, size_t):
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=t2b(center_t))
        o = bpy.context.active_object
        o.name = name
        o.scale = (size_t[0], size_t[2], size_t[1])
        objs.append(o)
        return o

    add_box("CarSillL", (0.86, 0.17, 0.45), (0.18, 0.34, 1.3))
    add_box("CarRoof", (0.0, 1.40, 0.05), (1.42, 0.05, 1.4))
    add_box("CarSeatL", (0.38, 0.36, -0.08), (0.48, 0.14, 0.50))
    add_box("CarSeatR", (-0.38, 0.36, -0.08), (0.48, 0.14, 0.50))
    add_box("CarConsole", (0.0, 0.32, 0.15), (0.24, 0.24, 0.90))

    # Hinged left door proxy
    pivot = bpy.data.objects.new("DoorPivotL", None)
    col.objects.link(pivot)
    pivot.location = t2b((CAR["xHinge"], 0.0, CAR["zHinge"]))
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=t2b((CAR["xHinge"], 0.56, CAR["zHinge"] - CAR["doorLen"] * 0.5)))
    door = bpy.context.active_object
    door.name = "CarDoorL"
    door.scale = (0.08, CAR["doorLen"], 0.72)
    door.parent = pivot
    door.matrix_parent_inverse = pivot.matrix_world.inverted()
    objs.append(door)
    return pivot, objs


def set_world_ik(arm_obj, pb_name, pos_three, rot_three=None):
    """Place an IK target/pole bone at an exact Three.js character-space world position."""
    pb = arm_obj.pose.bones[pb_name]
    rest_head = arm_obj.data.bones[pb_name].head_local
    pb.location = t2b(pos_three) - rest_head
    if rot_three is not None:
        pb.rotation_euler = rot_three


def set_pose_bone_three_rot(arm_obj, rest_mats, name, euler_three_xyz):
    """Apply a Three.js local XYZ Euler rotation cleanly onto a Blender pose bone."""
    pb = arm_obj.pose.bones[name]
    R_three = Euler(euler_three_xyz, "YXZ").to_matrix()
    R_b = M_T2B @ R_three @ M_B2T
    # Convert world delta rotation into bone-local space
    parent = BONE_PARENT[name]
    if parent:
        Rp_rest = rest_mats[parent]
        Rb_rest = rest_mats[name]
        R_local = (Rp_rest.transposed() @ R_b @ Rb_rest)
        # Note: since Blender pose_bone.rotation is relative to rest in local bone space
        # when parent also rotates, we keep chain rotations incremental via matrix_basis:
        R_basis = Rb_rest.transposed() @ R_b @ Rb_rest
    else:
        Rb_rest = rest_mats[name]
        R_basis = Rb_rest.transposed() @ R_b @ Rb_rest
    pb.rotation_mode = "QUATERNION"
    pb.rotation_quaternion = R_basis.to_quaternion()


def key_all_bones(arm_obj, frame):
    for pb in arm_obj.pose.bones:
        pb.keyframe_insert("location", frame=frame)
        if pb.rotation_mode == "QUATERNION":
            pb.keyframe_insert("rotation_quaternion", frame=frame)
        else:
            pb.keyframe_insert("rotation_euler", frame=frame)


def world_to_char(pt_car, origin_car, yaw_car):
    """Transform a point in Three.js car frame into character frame at (origin_car, yaw_car)."""
    dx = pt_car[0] - origin_car[0]
    dy = pt_car[1] - origin_car[1]
    dz = pt_car[2] - origin_car[2]
    cy = math.cos(yaw_car)
    sy = math.sin(yaw_car)
    # Three.js rotation Y by yaw: x' = x*cos + z*sin, z' = -x*sin + z*cos -> inverse is -yaw
    return (dx * cy - dz * sy, dy, dx * sy + dz * cy)


def smoothstep(a, b, x):
    if b <= a:
        return 1.0 if x >= b else 0.0
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3.0 - 2.0 * t)


def reset_pose(arm_obj):
    for pb in arm_obj.pose.bones:
        pb.location = (0.0, 0.0, 0.0)
        pb.rotation_quaternion = Quaternion((1.0, 0.0, 0.0, 0.0))
        pb.rotation_euler = Euler((0.0, 0.0, 0.0), "XYZ")


def author_clip(arm_obj, rest_mats, ik_constraints, name, keyframes, dur, door_fn, meta_fn):
    """Author a Blender Action from high-level biomechanical keyframes, smooth Bezier curves, and sample at 60 fps."""
    reset_pose(arm_obj)
    if arm_obj.animation_data is None:
        arm_obj.animation_data_create()
    action = bpy.data.actions.new(name)
    arm_obj.animation_data.action = action

    n_frames = int(round(dur * FPS)) + 1
    bpy.context.scene.frame_start = 0
    bpy.context.scene.frame_end = n_frames - 1

    # Insert explicit biomechanical keyframes into Blender's Action
    for kf in keyframes:
        t = kf["t"]
        frame = int(round(t * FPS))
        org = kf["org"]
        yaw = kf["yaw"]

        # Hips offset in character space relative to rest (0, 0.98, 0),
        # mapped through rest_mats["hips"]^T because pose_bone.location is in bone-rest space.
        hips_c = kf["hips"]
        hips_rest = BONE_REST_THREE["hips"]
        arm_obj.pose.bones["hips"].location = rest_mats["hips"].transposed() @ (M_T2B @ (Vector(hips_c) - hips_rest))
        # No direct rest offset issues: hips rotation in character space
        set_pose_bone_three_rot(arm_obj, rest_mats, "hips", kf["hips_rot"])

        for bname, erot in kf["bones"].items():
            set_pose_bone_three_rot(arm_obj, rest_mats, bname, erot)

        # Limbs via IK in character space (targets given in car frame or character frame)
        for side in ("L", "R"):
            ft_car = kf["foot" + side]
            ft_c = world_to_char(ft_car, org, yaw) if kf.get("car_space", True) else ft_car
            set_world_ik(arm_obj, "IK_foot" + side, ft_c)
            knee_pole = kf["pole_knee" + side]
            kp_c = world_to_char(knee_pole, org, yaw) if kf.get("car_space", True) else knee_pole
            set_world_ik(arm_obj, "POLE_knee" + side, kp_c)

            hd_car = kf["hand" + side]
            hd_c = world_to_char(hd_car, org, yaw) if kf.get("car_space", True) else hd_car
            set_world_ik(arm_obj, "IK_hand" + side, hd_c)
            el_pole = kf["pole_elbow" + side]
            ep_c = world_to_char(el_pole, org, yaw) if kf.get("car_space", True) else el_pole
            set_world_ik(arm_obj, "POLE_elbow" + side, ep_c)

            # IK blend weights
            ik_constraints["foot" + side].influence = kf.get("ik_foot" + side, 1.0)
            ik_constraints["hand" + side].influence = kf.get("ik_hand" + side, 1.0)

        key_all_bones(arm_obj, frame)
        for side in ("L", "R"):
            ik_constraints["foot" + side].keyframe_insert("influence", frame=frame)
            ik_constraints["hand" + side].keyframe_insert("influence", frame=frame)

    # Set smooth Bezier AUTO_CLAMPED handles on all fcurves so arcs flow without harsh pops
    slot = arm_obj.animation_data.action_slot
    for layer in action.layers:
        for strip in layer.strips:
            cb = strip.channelbag(slot)
            if not cb:
                continue
            for fc in cb.fcurves:
                for kp in fc.keyframe_points:
                    kp.interpolation = "BEZIER"
                    kp.handle_left_type = "AUTO_CLAMPED"
                    kp.handle_right_type = "AUTO_CLAMPED"

    # Evaluate every frame through Blender's depsgraph + IK solver and extract Three.js rig poses
    frames = []
    dg = bpy.context.evaluated_depsgraph_get()

    # Smoothly interpolate root org/yaw across keyframe times using cubic Hermite / smoothstep
    def eval_root(t):
        if t <= keyframes[0]["t"]:
            return keyframes[0]["org"], keyframes[0]["yaw"]
        for i in range(len(keyframes) - 1):
            a, b = keyframes[i], keyframes[i + 1]
            if t <= b["t"]:
                u = (t - a["t"]) / max(1e-6, b["t"] - a["t"])
                e = u * u * (3.0 - 2.0 * u)
                o = (
                    a["org"][0] + (b["org"][0] - a["org"][0]) * e,
                    a["org"][1] + (b["org"][1] - a["org"][1]) * e,
                    a["org"][2] + (b["org"][2] - a["org"][2]) * e,
                )
                return o, a["yaw"] + (b["yaw"] - a["yaw"]) * e
        return keyframes[-1]["org"], keyframes[-1]["yaw"]

    for f in range(n_frames):
        bpy.context.scene.frame_set(f)
        dg.update()
        t = f / FPS

        # Global rotations in Three.js character space from Blender pose bone delta rotations
        G_three = {}
        for bname in BONE_NAMES:
            pb = arm_obj.pose.bones[bname]
            R_pose_b = pb.matrix.to_3x3()
            R_rest_b = rest_mats[bname]
            D_b = R_pose_b @ R_rest_b.transposed()
            G_three[bname] = M_B2T @ D_b @ M_T2B

        # Local quaternions relative to parent (exact src/characters/rig.js convention)
        q_list = []
        for bname in BONE_NAMES:
            p = BONE_PARENT[bname]
            R_local = G_three[bname] if p is None else G_three[p].transposed() @ G_three[bname]
            q = R_local.to_quaternion().normalized()
            q_list.append(q)

        # Keep explicit foot/hand orientation tweaks where IK only drives up to ankle/wrist
        # (Blender IK aims thigh/shin to ankle; foot & toe keep clean orientation toward target)
        hips_pos = b2t(arm_obj.pose.bones["hips"].head)
        org, yaw = eval_root(t)
        door = door_fn(t)
        meta = meta_fn(t, q_list, G_three, hips_pos)
        # Apply any authored foot/toe/hand pitch overrides in meta before packing
        for bname, q_override in meta.get("rot_override", {}).items():
            idx = BONE_NAMES.index(bname)
            q_list[idx] = q_override

        frames.append({
            "q": q_list,
            "hips": hips_pos,
            "root": (org[0], org[1], org[2], yaw),
            "door": door,
            "reach": meta["reach"],
            "wheelW": meta["wheelW"],
            "seatW": meta["seatW"],
            "feet": meta["feet"],
            "grip": meta["grip"],
            "c": meta["c"],
        })

    return frames


def quat_from_euler_three(x, y, z, order="YXZ"):
    R = Euler((x, y, z), order).to_matrix()
    return R.to_quaternion().normalized()


def local_from_global(G_parent, R_global_three):
    return (G_parent.transposed() @ R_global_three).to_quaternion().normalized()


def build_enter_L_keyframes():
    """GTA-style driver-side entry: approach settle -> handle grab -> step-back door swing
    -> pocket duck + right leg over sill -> hip-first seat drop + left leg swing -> door pull shut."""
    return [
        {   # 0.00s: Arrived at A beside door, turning slightly toward handle
            "t": 0.00,
            "org": (1.33, 0.0, -0.02),
            "yaw": -0.42,
            "hips": (0.0, 0.96, 0.0),
            "hips_rot": (0.05, 0.05, -0.02),
            "bones": {
                "spine1": (0.04, -0.03, 0.0),
                "spine2": (0.05, -0.06, 0.0),
                "spine3": (0.04, -0.08, 0.0),
                "neck": (-0.04, -0.08, 0.0),
                "head": (-0.03, -0.10, 0.0),
                "clavL": (0.0, 0.0, -0.05),
                "clavR": (0.0, 0.0, 0.05),
            },
            "footL": (1.42, 0.085, 0.05),
            "footR": (1.23, 0.085, -0.09),
            "pole_kneeL": (1.30, 0.50, 0.55),
            "pole_kneeR": (1.10, 0.50, 0.45),
            "handL": (1.50, 0.88, -0.12),
            "handR": (1.15, 0.89, 0.08),
            "pole_elbowL": (1.68, 1.08, -0.40),
            "pole_elbowR": (1.08, 1.10, -0.35),
        },
        {   # 0.36s: Reach & grab handle — weight shifts forward, torso leans, left arm counters back
            "t": 0.36,
            "org": (1.33, 0.0, 0.01),
            "yaw": -0.58,
            "hips": (0.01, 0.92, 0.02),
            "hips_rot": (0.14, 0.10, -0.04),
            "bones": {
                "spine1": (0.10, -0.08, 0.0),
                "spine2": (0.12, -0.10, -0.02),
                "spine3": (0.10, -0.12, -0.02),
                "neck": (-0.10, -0.06, 0.02),
                "head": (-0.08, -0.08, 0.02),
                "clavL": (0.0, 0.06, -0.08),
                "clavR": (0.0, -0.14, 0.06),
            },
            "footL": (1.42, 0.085, 0.05),
            "footR": (1.23, 0.085, -0.08),
            "pole_kneeL": (1.28, 0.48, 0.55),
            "pole_kneeR": (1.08, 0.48, 0.45),
            "handL": (1.54, 0.86, -0.22),
            "handR": CAR["handle"],
            "pole_elbowL": (1.74, 1.12, -0.45),
            "pole_elbowR": (1.06, 1.08, -0.35),
        },
        {   # 0.65s: Door swings halfway open; left foot steps back out of door arc; right hand follows handle
            "t": 0.65,
            "org": (1.46, 0.0, -0.10),
            "yaw": -0.46,
            "hips": (-0.02, 0.93, -0.01),
            "hips_rot": (0.10, 0.02, 0.04),
            "bones": {
                "spine1": (0.08, -0.05, 0.02),
                "spine2": (0.08, -0.06, 0.02),
                "spine3": (0.06, -0.06, 0.0),
                "neck": (-0.06, -0.04, 0.0),
                "head": (-0.04, -0.06, 0.0),
                "clavL": (0.0, -0.06, -0.02),
                "clavR": (0.0, -0.12, 0.04),
            },
            "footL": (1.60, 0.14, -0.22),
            "footR": (1.26, 0.085, -0.09),
            "pole_kneeL": (1.48, 0.52, 0.25),
            "pole_kneeR": (1.12, 0.48, 0.42),
            "handL": (1.64, 0.96, 0.18),
            "handR": door_world_pt("L", CAR["handle"], 0.48),
            "pole_elbowL": (1.82, 1.08, -0.15),
            "pole_elbowR": (1.14, 1.08, -0.28),
        },
        {   # 0.92s: Door wide open, standing at A2; left hand catches door upper frame, right hand heads toward A-pillar
            "t": 0.92,
            "org": (1.53, 0.0, -0.16),
            "yaw": -0.36,
            "hips": (0.0, 0.95, 0.0),
            "hips_rot": (0.06, -0.04, 0.02),
            "bones": {
                "spine1": (0.05, -0.04, 0.0),
                "spine2": (0.06, -0.06, 0.0),
                "spine3": (0.05, -0.06, 0.0),
                "neck": (-0.05, -0.06, 0.0),
                "head": (-0.04, -0.06, 0.0),
                "clavL": (0.0, -0.10, 0.04),
                "clavR": (0.0, -0.10, 0.04),
            },
            "footL": (1.60, 0.085, -0.24),
            "footR": (1.42, 0.12, -0.14),
            "pole_kneeL": (1.48, 0.50, 0.25),
            "pole_kneeR": (1.28, 0.52, 0.36),
            "handL": door_world_pt("L", (0.90, 0.96, 0.22), 0.95),
            "handR": (1.02, 1.05, 0.18),
            "pole_elbowL": (1.76, 1.04, -0.10),
            "pole_elbowR": (1.16, 1.06, -0.20),
        },
        {   # 1.24s: Step into doorway pocket B — left foot planted outside, right leg lifting high over sill, head ducking
            "t": 1.24,
            "org": (1.18, 0.0, 0.24),
            "yaw": -0.56,
            "hips": (-0.02, 0.84, 0.02),
            "hips_rot": (0.16, -0.06, 0.06),
            "bones": {
                "spine1": (0.18, -0.05, 0.04),
                "spine2": (0.22, -0.06, 0.06),
                "spine3": (0.18, -0.05, 0.06),
                "neck": (0.10, -0.04, 0.0),
                "head": (0.06, -0.06, 0.02),
                "clavL": (0.0, -0.08, 0.02),
                "clavR": (0.0, -0.14, 0.06),
            },
            "footL": (1.27, 0.085, 0.22),
            "footR": (0.86, 0.53, 0.26),
            "pole_kneeL": (1.04, 0.48, 0.65),
            "pole_kneeR": (0.68, 0.82, 0.72),
            "handL": door_world_pt("L", CAR["pull"], 1.0),
            "handR": CAR["aPillar"],
            "pole_elbowL": (1.44, 0.96, 0.08),
            "pole_elbowR": (0.94, 0.98, 0.02),
        },
        {   # 1.56s: Hip-first drop onto seat bolster, right foot landing in footwell, left foot pushing off ground
            "t": 1.56,
            "org": (0.64, 0.0, 0.04),
            "yaw": -0.34,
            "hips": (0.03, 0.58, -0.02),
            "hips_rot": (-0.08, 0.14, -0.12),
            "bones": {
                "spine1": (0.20, 0.08, -0.06),
                "spine2": (0.22, 0.10, -0.08),
                "spine3": (0.18, 0.08, -0.06),
                "neck": (0.08, 0.05, 0.0),
                "head": (0.02, 0.04, 0.02),
                "clavL": (0.0, -0.10, 0.04),
                "clavR": (0.0, -0.10, 0.04),
            },
            "footL": (1.08, 0.34, 0.14),
            "footR": (0.30, 0.24, 0.46),
            "pole_kneeL": (0.84, 0.66, 0.65),
            "pole_kneeR": (0.24, 0.56, 0.40),
            "handL": door_world_pt("L", CAR["pull"], 1.0),
            "handR": (0.25, 0.92, 0.34),
            "pole_elbowL": (1.12, 0.78, 0.12),
            "pole_elbowR": (0.12, 0.72, 0.02),
        },
        {   # 1.90s: Hips settle in seat cushion, left leg swinging over sill into footwell, torso straightening
            "t": 1.90,
            "org": (0.38, 0.0, -0.08),
            "yaw": -0.06,
            "hips": (0.0, 0.485, -0.06),
            "hips_rot": (-0.26, 0.04, -0.04),
            "bones": {
                "spine1": (0.08, 0.04, -0.02),
                "spine2": (0.10, 0.06, -0.02),
                "spine3": (0.08, 0.06, -0.02),
                "neck": (0.06, 0.04, 0.0),
                "head": (0.02, 0.04, 0.0),
                "clavL": (0.0, -0.12, 0.06),
                "clavR": (0.0, -0.08, 0.04),
            },
            "footL": (0.56, 0.30, 0.44),
            "footR": (0.26, 0.24, 0.50),
            "pole_kneeL": (0.54, 0.62, 0.36),
            "pole_kneeR": (0.22, 0.54, 0.38),
            "handL": door_world_pt("L", CAR["pull"], 0.95),
            "handR": (0.21, 0.90, 0.34),
            "pole_elbowL": (0.86, 0.72, -0.04),
            "pole_elbowR": (0.08, 0.68, -0.02),
        },
        {   # 2.28s: Left arm pulling door almost shut, cushion rebounds slightly, right hand on wheel
            "t": 2.28,
            "org": (0.38, 0.0, -0.08),
            "yaw": 0.0,
            "hips": (0.0, 0.502, -0.06),
            "hips_rot": (-0.26, 0.0, 0.02),
            "bones": {
                "spine1": (0.06, -0.03, 0.02),
                "spine2": (0.08, -0.04, 0.02),
                "spine3": (0.06, -0.04, 0.02),
                "neck": (0.06, 0.02, 0.0),
                "head": (0.0, 0.02, 0.0),
                "clavL": (0.0, -0.10, 0.04),
                "clavR": (0.0, -0.08, 0.03),
            },
            "footL": (0.50, 0.24, 0.52),
            "footR": (0.26, 0.24, 0.52),
            "pole_kneeL": (0.54, 0.54, 0.38),
            "pole_kneeR": (0.22, 0.54, 0.38),
            "handL": door_world_pt("L", CAR["pull"], 0.22),
            "handR": (0.21, 0.90, 0.34),
            "pole_elbowL": (0.78, 0.72, -0.04),
            "pole_elbowR": (0.08, 0.68, -0.02),
        },
        {   # 2.55s: Door latched shut, both hands settled on steering wheel (exact driving pose!)
            "t": 2.55,
            "org": (0.38, 0.0, -0.08),
            "yaw": 0.0,
            "hips": (0.0, 0.50, -0.06),
            "hips_rot": (-0.26, 0.0, 0.0),
            "bones": {
                "spine1": (0.06, 0.0, 0.0),
                "spine2": (0.08, 0.0, 0.0),
                "spine3": (0.06, 0.0, 0.0),
                "neck": (0.06, 0.0, 0.0),
                "head": (0.0, 0.0, 0.0),
                "clavL": (0.0, -0.08, 0.03),
                "clavR": (0.0, -0.08, 0.03),
            },
            "footL": (0.50, 0.24, 0.52),
            "footR": (0.26, 0.24, 0.52),
            "pole_kneeL": (0.54, 0.54, 0.38),
            "pole_kneeR": (0.22, 0.54, 0.38),
            "handL": (0.55, 0.90, 0.34),
            "handR": (0.21, 0.90, 0.34),
            "pole_elbowL": (0.68, 0.68, -0.02),
            "pole_elbowR": (0.08, 0.68, -0.02),
        },
    ]


def build_shift_R_to_L_keyframes():
    """GTA-style passenger-to-driver shift across the center console."""
    return [
        {   # 0.00s: Seated in passenger seat (-0.38), hands relaxed after shutting passenger door
            "t": 0.00,
            "org": (-0.38, 0.0, -0.08),
            "yaw": 0.0,
            "hips": (0.0, 0.50, -0.06),
            "hips_rot": (-0.26, 0.0, 0.0),
            "bones": {
                "spine1": (0.06, 0.0, 0.0),
                "spine2": (0.08, 0.0, 0.0),
                "spine3": (0.06, 0.0, 0.0),
                "neck": (0.06, 0.0, 0.0),
                "head": (0.0, 0.0, 0.0),
                "clavL": (0.0, -0.04, 0.0),
                "clavR": (0.0, -0.04, 0.0),
            },
            "footL": (-0.26, 0.24, 0.52),
            "footR": (-0.50, 0.24, 0.52),
            "pole_kneeL": (-0.22, 0.54, 0.38),
            "pole_kneeR": (-0.54, 0.54, 0.38),
            "handL": (-0.20, 0.66, 0.16),
            "handR": (-0.56, 0.66, 0.16),
            "pole_elbowL": (-0.12, 0.72, -0.08),
            "pole_elbowR": (-0.64, 0.72, -0.08),
        },
        {   # 0.24s: Lean forward/left, left hand grabs steering wheel/dash, right hand braces on seat bolster, hips lift
            "t": 0.24,
            "org": (-0.22, 0.0, -0.06),
            "yaw": 0.22,
            "hips": (0.0, 0.57, -0.04),
            "hips_rot": (-0.14, 0.08, 0.08),
            "bones": {
                "spine1": (0.14, 0.08, -0.04),
                "spine2": (0.16, 0.10, -0.06),
                "spine3": (0.14, 0.08, -0.04),
                "neck": (0.08, 0.05, 0.0),
                "head": (0.04, 0.04, 0.0),
                "clavL": (0.0, -0.14, 0.06),
                "clavR": (0.0, 0.04, -0.06),
            },
            "footL": (0.12, 0.38, 0.42),
            "footR": (-0.42, 0.26, 0.48),
            "pole_kneeL": (0.18, 0.66, 0.34),
            "pole_kneeR": (-0.44, 0.56, 0.36),
            "handL": (0.24, 0.88, 0.30),
            "handR": (-0.42, 0.48, -0.02),
            "pole_elbowL": (0.08, 0.78, -0.04),
            "pole_elbowR": (-0.66, 0.74, -0.18),
        },
        {   # 0.54s: Hips slide across console, left foot plants in driver footwell, right leg clears tunnel
            "t": 0.54,
            "org": (0.14, 0.0, -0.07),
            "yaw": 0.14,
            "hips": (0.0, 0.56, -0.05),
            "hips_rot": (-0.18, 0.04, -0.08),
            "bones": {
                "spine1": (0.12, 0.04, 0.04),
                "spine2": (0.14, 0.04, 0.06),
                "spine3": (0.12, 0.04, 0.04),
                "neck": (0.06, 0.02, 0.0),
                "head": (0.02, 0.02, 0.0),
                "clavL": (0.0, -0.10, 0.04),
                "clavR": (0.0, -0.10, 0.04),
            },
            "footL": (0.48, 0.24, 0.50),
            "footR": (0.04, 0.40, 0.40),
            "pole_kneeL": (0.50, 0.56, 0.38),
            "pole_kneeR": (0.04, 0.68, 0.32),
            "handL": (0.52, 0.90, 0.34),
            "handR": (-0.06, 0.72, 0.18),
            "pole_elbowL": (0.64, 0.74, -0.04),
            "pole_elbowR": (-0.18, 0.74, -0.12),
        },
        {   # 0.74s: Hips drop into driver cushion, right foot lands in footwell
            "t": 0.74,
            "org": (0.38, 0.0, -0.08),
            "yaw": 0.02,
            "hips": (0.0, 0.485, -0.06),
            "hips_rot": (-0.26, 0.0, -0.02),
            "bones": {
                "spine1": (0.08, 0.02, 0.0),
                "spine2": (0.09, 0.02, 0.0),
                "spine3": (0.07, 0.02, 0.0),
                "neck": (0.06, 0.0, 0.0),
                "head": (0.02, 0.0, 0.0),
                "clavL": (0.0, -0.08, 0.03),
                "clavR": (0.0, -0.08, 0.03),
            },
            "footL": (0.50, 0.24, 0.52),
            "footR": (0.26, 0.24, 0.50),
            "pole_kneeL": (0.54, 0.54, 0.38),
            "pole_kneeR": (0.22, 0.54, 0.38),
            "handL": (0.55, 0.90, 0.34),
            "handR": (0.18, 0.86, 0.30),
            "pole_elbowL": (0.68, 0.68, -0.02),
            "pole_elbowR": (0.06, 0.68, -0.04),
        },
        {   # 0.90s: Settled in driver seat with both hands on steering wheel
            "t": 0.90,
            "org": (0.38, 0.0, -0.08),
            "yaw": 0.0,
            "hips": (0.0, 0.50, -0.06),
            "hips_rot": (-0.26, 0.0, 0.0),
            "bones": {
                "spine1": (0.06, 0.0, 0.0),
                "spine2": (0.08, 0.0, 0.0),
                "spine3": (0.06, 0.0, 0.0),
                "neck": (0.06, 0.0, 0.0),
                "head": (0.0, 0.0, 0.0),
                "clavL": (0.0, -0.08, 0.03),
                "clavR": (0.0, -0.08, 0.03),
            },
            "footL": (0.50, 0.24, 0.52),
            "footR": (0.26, 0.24, 0.52),
            "pole_kneeL": (0.54, 0.54, 0.38),
            "pole_kneeR": (0.22, 0.54, 0.38),
            "handL": (0.55, 0.90, 0.34),
            "handR": (0.21, 0.90, 0.34),
            "pole_elbowL": (0.68, 0.68, -0.02),
            "pole_elbowR": (0.08, 0.68, -0.02),
        },
    ]


def build_exit_L_keyframes():
    """GTA-style driver-side exit: push door open -> pivot & far leg out -> stand & duck out -> step back & shut door."""
    return [
        {   # 0.00s: Seated driving pose
            "t": 0.00,
            "org": (0.38, 0.0, -0.08),
            "yaw": 0.0,
            "hips": (0.0, 0.50, -0.06),
            "hips_rot": (-0.26, 0.0, 0.0),
            "bones": {
                "spine1": (0.06, 0.0, 0.0),
                "spine2": (0.08, 0.0, 0.0),
                "spine3": (0.06, 0.0, 0.0),
                "neck": (0.06, 0.0, 0.0),
                "head": (0.0, 0.0, 0.0),
                "clavL": (0.0, -0.08, 0.03),
                "clavR": (0.0, -0.08, 0.03),
            },
            "footL": (0.50, 0.24, 0.52),
            "footR": (0.26, 0.24, 0.52),
            "pole_kneeL": (0.54, 0.54, 0.38),
            "pole_kneeR": (0.22, 0.54, 0.38),
            "handL": (0.55, 0.90, 0.34),
            "handR": (0.21, 0.90, 0.34),
            "pole_elbowL": (0.68, 0.68, -0.02),
            "pole_elbowR": (0.08, 0.68, -0.02),
        },
        {   # 0.42s: Left hand pushes door open, hips pivot toward opening, right hand braces on wheel/pillar
            "t": 0.42,
            "org": (0.48, 0.0, -0.05),
            "yaw": 0.45,
            "hips": (0.0, 0.53, -0.03),
            "hips_rot": (-0.16, 0.06, 0.08),
            "bones": {
                "spine1": (0.12, 0.05, 0.02),
                "spine2": (0.14, 0.06, 0.02),
                "spine3": (0.10, 0.04, 0.0),
                "neck": (0.04, 0.04, 0.0),
                "head": (0.0, 0.04, 0.0),
                "clavL": (0.0, -0.10, 0.04),
                "clavR": (0.0, -0.08, 0.02),
            },
            "footL": (0.86, 0.42, 0.22),
            "footR": (0.34, 0.24, 0.44),
            "pole_kneeL": (0.88, 0.68, 0.55),
            "pole_kneeR": (0.32, 0.56, 0.36),
            "handL": door_world_pt("L", CAR["pull"], 0.72),
            "handR": (0.46, 0.92, 0.32),
            "pole_elbowL": (1.02, 0.78, -0.04),
            "pole_elbowR": (0.20, 0.74, -0.02),
        },
        {   # 0.88s: Left foot plants firmly outside on tarmac; ducking forward as weight shifts out
            "t": 0.88,
            "org": (1.05, 0.0, 0.14),
            "yaw": 0.48,
            "hips": (-0.02, 0.66, 0.0),
            "hips_rot": (0.08, 0.04, 0.08),
            "bones": {
                "spine1": (0.22, 0.04, 0.02),
                "spine2": (0.24, 0.04, 0.02),
                "spine3": (0.18, 0.02, 0.0),
                "neck": (0.06, 0.02, 0.0),
                "head": (0.02, 0.02, 0.0),
                "clavL": (0.0, -0.06, 0.02),
                "clavR": (0.0, -0.12, 0.04),
            },
            "footL": (1.24, 0.085, 0.24),
            "footR": (0.84, 0.48, 0.26),
            "pole_kneeL": (1.42, 0.50, 0.52),
            "pole_kneeR": (0.98, 0.76, 0.60),
            "handL": door_world_pt("L", CAR["pull"], 1.0),
            "handR": CAR["aPillar"],
            "pole_elbowL": (1.36, 0.88, 0.04),
            "pole_elbowR": (0.76, 0.90, -0.02),
        },
        {   # 1.32s: Standing upright in pocket, both feet on tarmac, left hand on open door edge
            "t": 1.32,
            "org": (1.25, 0.0, 0.18),
            "yaw": 0.34,
            "hips": (0.0, 0.94, 0.0),
            "hips_rot": (0.05, 0.0, 0.02),
            "bones": {
                "spine1": (0.04, 0.0, 0.0),
                "spine2": (0.04, 0.0, 0.0),
                "spine3": (0.03, 0.0, 0.0),
                "neck": (-0.03, 0.0, 0.0),
                "head": (-0.02, 0.0, 0.0),
                "clavL": (0.0, -0.06, 0.02),
                "clavR": (0.0, -0.02, 0.0),
            },
            "footL": (1.26, 0.085, 0.28),
            "footR": (1.24, 0.085, 0.08),
            "pole_kneeL": (1.46, 0.50, 0.46),
            "pole_kneeR": (1.44, 0.50, 0.24),
            "handL": door_world_pt("L", (0.92, 0.92, 0.06), 1.0),
            "handR": (1.16, 0.88, 0.04),
            "pole_elbowL": (1.58, 1.06, -0.06),
            "pole_elbowR": (1.14, 1.08, -0.22),
        },
        {   # 1.72s: Stepped back to A2, turning toward door to swing it shut
            "t": 1.72,
            "org": (1.52, 0.0, -0.18),
            "yaw": -0.35,
            "hips": (0.0, 0.94, 0.0),
            "hips_rot": (0.08, -0.04, -0.02),
            "bones": {
                "spine1": (0.08, -0.06, 0.0),
                "spine2": (0.09, -0.08, 0.0),
                "spine3": (0.07, -0.06, 0.0),
                "neck": (-0.06, -0.04, 0.0),
                "head": (-0.04, -0.04, 0.0),
                "clavL": (0.0, -0.06, 0.02),
                "clavR": (0.0, -0.10, 0.04),
            },
            "footL": (1.62, 0.085, -0.22),
            "footR": (1.42, 0.085, -0.14),
            "pole_kneeL": (1.50, 0.50, 0.22),
            "pole_kneeR": (1.30, 0.50, 0.30),
            "handL": (1.64, 0.88, -0.26),
            "handR": door_world_pt("L", (0.94, 0.90, 0.04), 0.72),
            "pole_elbowL": (1.76, 1.08, -0.45),
            "pole_elbowR": (1.28, 1.08, -0.26),
        },
        {   # 2.20s: Door shut, relaxed standing pose at A2
            "t": 2.20,
            "org": (1.52, 0.0, -0.18),
            "yaw": -0.25,
            "hips": (0.0, 0.97, 0.0),
            "hips_rot": (0.04, 0.0, 0.0),
            "bones": {
                "spine1": (0.03, 0.0, 0.0),
                "spine2": (0.03, 0.0, 0.0),
                "spine3": (0.02, 0.0, 0.0),
                "neck": (-0.02, 0.0, 0.0),
                "head": (-0.02, 0.0, 0.0),
                "clavL": (0.0, 0.0, -0.04),
                "clavR": (0.0, 0.0, 0.04),
            },
            "footL": (1.62, 0.085, -0.20),
            "footR": (1.42, 0.085, -0.14),
            "pole_kneeL": (1.52, 0.50, 0.24),
            "pole_kneeR": (1.34, 0.50, 0.30),
            "handL": (1.68, 0.88, -0.22),
            "handR": (1.30, 0.88, -0.14),
            "pole_elbowL": (1.76, 1.12, -0.42),
            "pole_elbowR": (1.24, 1.12, -0.34),
        },
    ]


def mirror_keyframes(kfs):
    """Mirror a left-side clip cleanly onto the right (-X) passenger side."""
    out = []
    for kf in kfs:
        def mx(v):
            return (-v[0], v[1], v[2])

        def mr(e):
            return (e[0], -e[1], -e[2])

        bones = {}
        for k, v in kf["bones"].items():
            if k.endswith("L"):
                bones[k[:-1] + "R"] = mr(v)
            elif k.endswith("R"):
                bones[k[:-1] + "L"] = mr(v)
            else:
                bones[k] = mr(v)

        out.append({
            "t": kf["t"],
            "org": mx(kf["org"]),
            "yaw": -kf["yaw"],
            "hips": mx(kf["hips"]),
            "hips_rot": mr(kf["hips_rot"]),
            "bones": bones,
            "footL": mx(kf["footR"]),
            "footR": mx(kf["footL"]),
            "pole_kneeL": mx(kf["pole_kneeR"]),
            "pole_kneeR": mx(kf["pole_kneeL"]),
            "handL": mx(kf["handR"]),
            "handR": mx(kf["handL"]),
            "pole_elbowL": mx(kf["pole_elbowR"]),
            "pole_elbowR": mx(kf["pole_elbowL"]),
        })
    return out


def encode_clip(name, kind, frames):
    """Encode frames into compact Int16/base64 JSON compatible with src/characters/mocap/index.js."""
    n = len(frames)
    nb = len(BONE_NAMES)
    q_arr = []
    p_arr = []
    root_arr = []
    door_arr = []
    reach_arr = []
    wheel_arr = []
    seat_arr = []
    feet_arr = []
    grip_arr = []
    c_arr = []

    for f in frames:
        for q in f["q"]:
            # Three.js Quaternion order is (x, y, z, w); Blender Quaternion is (w, x, y, z)
            q_arr.extend([
                max(-32767, min(32767, int(round(q.x * 32767)))),
                max(-32767, min(32767, int(round(q.y * 32767)))),
                max(-32767, min(32767, int(round(q.z * 32767)))),
                max(-32767, min(32767, int(round(q.w * 32767)))),
            ])
        hp = f["hips"]
        p_arr.extend([
            max(-32767, min(32767, int(round(hp.x * 1000)))),
            max(-32767, min(32767, int(round(hp.y * 1000)))),
            max(-32767, min(32767, int(round(hp.z * 1000)))),
        ])
        rx, ry, rz, ryaw = f["root"]
        root_arr.extend([
            max(-32767, min(32767, int(round(rx * 1000)))),
            max(-32767, min(32767, int(round(ry * 1000)))),
            max(-32767, min(32767, int(round(rz * 1000)))),
            max(-32767, min(32767, int(round(ryaw * 10000)))),
        ])
        door_arr.append(round(f["door"], 4))
        reach_arr.append([round(f["reach"][0], 3), round(f["reach"][1], 3)])
        wheel_arr.append(round(f["wheelW"], 3))
        seat_arr.append(round(f["seatW"], 3))
        feet_arr.append(f["feet"])
        grip_arr.append([round(f["grip"][0], 3), round(f["grip"][1], 3)])
        c_arr.append(f["c"])

    def b64_i16(vals):
        return base64.b64encode(struct.pack(f"<{len(vals)}h", *vals)).decode("ascii")

    def b64_u8(vals):
        return base64.b64encode(bytes(vals)).decode("ascii")

    return {
        "kind": kind,
        "n": n,
        "dur": round((n - 1) / FPS, 4),
        "q": b64_i16(q_arr),
        "p": b64_i16(p_arr),
        "c": b64_u8(c_arr),
        "root": b64_i16(root_arr),
        "door": door_arr,
        "reach": reach_arr,
        "wheelW": wheel_arr,
        "seatW": seat_arr,
        "feet": feet_arr,
        "grip": grip_arr,
        "src": "Authored in Blender 5.3 (tools/mocap/blender_car_entry.py)",
    }


def main():
    clear_scene()
    arm_obj, rest_mats, ik_constraints = build_rig()
    build_proxy_car()

    def foot_toe_overrides(G_three, feet_mode, t, yaw, side_sign=1.0, seated=False):
        """Keep feet cleanly oriented on ground or pitched slightly when lifting over sill."""
        # Foot pitch/yaw in world/character space
        ov = {}
        for side, idx_f, idx_t in (("L", 0, 0), ("R", 1, 1)):
            m = feet_mode[idx_f]
            if m == 2:  # seated in footwell
                p, tb = -0.22, 0.0
            elif m == 1:  # planted flat on ground
                p, tb = 0.0, 0.0
            else:  # lifting over sill: toes gently pointed down
                p, tb = 0.28, -0.15
            R_foot = Euler((p, 0.08 * (1 if side == "L" else -1), 0.0), "YXZ").to_matrix()
            shin = "shin" + side
            ov["foot" + side] = local_from_global(G_three[shin], R_foot)
            ov["toe" + side] = quat_from_euler_three(tb, 0.0, 0.0)
        return ov

    # 1. car_enter_L (2.55s)
    def door_enter(t):
        if t < 0.36:
            return 0.0
        if t < 0.96:
            return smoothstep(0.36, 0.96, t)
        if t < 1.92:
            return 1.0
        return 1.0 - smoothstep(1.92, 2.38, t)

    def meta_enter(side):
        def fn(t, q_list, G_three, hips_pos):
            near = 1 if side == "L" else 0
            far = 1 - near
            # Handle hand = R for L-door, L for R-door; Inner pull hand = L for L-door, R for R-door
            h_idx = 1 if side == "L" else 0
            i_idx = 1 - h_idx
            # Reach weights: handle (0.14..0.68), pull (0.85..2.32)
            rw_h = smoothstep(0.14, 0.34, t) * (1.0 - smoothstep(0.56, 0.72, t))
            rw_i = smoothstep(0.84, 1.04, t) * (1.0 - smoothstep(2.22, 2.36, t))
            reach = [0.0, 0.0]
            reach[h_idx] = rw_h
            reach[i_idx] = rw_i
            wheelW = smoothstep(2.15, 2.50, t)
            seatW = smoothstep(1.38, 1.88, t)
            # feet mode: 1 = ground, 0 = air/sill, 2 = footwell
            feet = [1, 1]
            if t >= 1.02 and t < 1.56:
                feet[near] = 0
            elif t >= 1.56:
                feet[near] = 2
            if t >= 1.44 and t < 1.92:
                feet[far] = 0
            elif t >= 1.92:
                feet[far] = 2
            grip = [0.0, 0.0]
            grip[h_idx] = smoothstep(0.18, 0.34, t) * (1.0 - smoothstep(0.56, 0.72, t))
            grip[i_idx] = smoothstep(0.86, 1.04, t) * (1.0 - smoothstep(2.22, 2.36, t))
            c = (1 if feet[0] == 1 else 0) | (2 if feet[1] == 1 else 0)
            ov = foot_toe_overrides(G_three, feet, t, 0.0)
            return {"reach": reach, "wheelW": wheelW, "seatW": seatW, "feet": feet, "grip": grip, "c": c, "rot_override": ov}
        return fn

    kf_enter_L = build_enter_L_keyframes()
    frames_enter_L = author_clip(arm_obj, rest_mats, ik_constraints, "car_enter_L", kf_enter_L, 2.55, door_enter, meta_enter("L"))

    # 2. car_enter_R (2.55s, mirrored for passenger side)
    kf_enter_R = mirror_keyframes(kf_enter_L)
    frames_enter_R = author_clip(arm_obj, rest_mats, ik_constraints, "car_enter_R", kf_enter_R, 2.55, door_enter, meta_enter("R"))

    # 3. car_shift_R_to_L (0.90s, passenger seat -> driver seat across console)
    def door_zero(t):
        return 0.0

    def meta_shift(t, q_list, G_three, hips_pos):
        feet = [2, 2]
        if 0.08 <= t < 0.48:
            feet[0] = 0
        if 0.24 <= t < 0.70:
            feet[1] = 0
        ov = foot_toe_overrides(G_three, feet, t, 0.0)
        return {
            "reach": [0.0, 0.0],
            "wheelW": smoothstep(0.56, 0.88, t),
            "seatW": 1.0,
            "feet": feet,
            "grip": [0.0, 0.0],
            "c": 0,
            "rot_override": ov,
        }

    kf_shift = build_shift_R_to_L_keyframes()
    frames_shift = author_clip(arm_obj, rest_mats, ik_constraints, "car_shift_R_to_L", kf_shift, 0.90, door_zero, meta_shift)

    # 4 & 5. car_exit_L / car_exit_R (2.20s)
    def door_exit(t):
        if t < 0.08:
            return 0.0
        if t < 0.56:
            return smoothstep(0.08, 0.56, t)
        if t < 1.66:
            return 1.0
        return 1.0 - smoothstep(1.66, 2.10, t)

    def meta_exit(side):
        def fn(t, q_list, G_three, hips_pos):
            near = 1 if side == "L" else 0
            far = 1 - near
            h_idx = 1 if side == "L" else 0
            i_idx = 1 - h_idx
            rw_i = smoothstep(0.05, 0.16, t) * (1.0 - smoothstep(0.45, 0.65, t))
            rw_h = smoothstep(1.48, 1.66, t) * (1.0 - smoothstep(1.94, 2.10, t))
            reach = [0.0, 0.0]
            reach[i_idx] = rw_i
            reach[h_idx] = rw_h
            wheelW = 1.0 - smoothstep(0.0, 0.18, t)
            seatW = 1.0 - smoothstep(0.55, 1.15, t)
            feet = [1, 1]
            if t < 0.35:
                feet[far] = 2
            elif t < 0.86:
                feet[far] = 0
            if t < 0.72:
                feet[near] = 2
            elif t < 1.28:
                feet[near] = 0
            grip = [0.0, 0.0]
            grip[i_idx] = rw_i
            grip[h_idx] = rw_h
            c = (1 if feet[0] == 1 else 0) | (2 if feet[1] == 1 else 0)
            ov = foot_toe_overrides(G_three, feet, t, 0.0)
            return {"reach": reach, "wheelW": wheelW, "seatW": seatW, "feet": feet, "grip": grip, "c": c, "rot_override": ov}
        return fn

    kf_exit_L = build_exit_L_keyframes()
    frames_exit_L = author_clip(arm_obj, rest_mats, ik_constraints, "car_exit_L", kf_exit_L, 2.20, door_exit, meta_exit("L"))
    kf_exit_R = mirror_keyframes(kf_exit_L)
    frames_exit_R = author_clip(arm_obj, rest_mats, ik_constraints, "car_exit_R", kf_exit_R, 2.20, door_exit, meta_exit("R"))

    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    out_path = os.path.join(repo_root, "src", "characters", "mocap", "car_clips.json")

    payload = {
        "source": "Authored in Blender 5.3 with 2-bone IK and Bezier F-curves (tools/mocap/blender_car_entry.py)",
        "fps": FPS,
        "bones": BONE_NAMES,
        "carRef": {
            "W2": CAR["W2"],
            "zRear": CAR["zRear"],
            "seatX": CAR["seatX"],
            "seatZ": CAR["seatZ"],
            "sillY": CAR["sillY"],
            "floorY": CAR["floorY"],
        },
        "clips": {
            "car_enter_L": encode_clip("car_enter_L", "car", frames_enter_L),
            "car_enter_R": encode_clip("car_enter_R", "car", frames_enter_R),
            "car_shift_R_to_L": encode_clip("car_shift_R_to_L", "car", frames_shift),
            "car_exit_L": encode_clip("car_exit_L", "car", frames_exit_L),
            "car_exit_R": encode_clip("car_exit_R", "car", frames_exit_R),
        },
    }
    with open(out_path, "w") as fp:
        json.dump(payload, fp, separators=(",", ":"))
    print(f"WROTE {out_path} ({os.path.getsize(out_path)} bytes, {len(payload['clips'])} clips)")


if __name__ == "__main__":
    main()
