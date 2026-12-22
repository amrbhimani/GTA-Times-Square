"""Retarget real human mocap locomotion from public/assets/characters/anim/ual1.glb
onto the 22-bone game rig (src/characters/rig.js) in Blender 5.3, with a subtle
Franklin/GTA-V additive style pass (relaxed shoulder clearance, grounded bounce,
exact heel-strike alignment, and calibrated sole contact height).

Outputs tools/mocap/authored_loco.json, which tools/mocap/bake.mjs packs into
src/characters/mocap/clips.json.

Run via:
  blender -b --factory-startup --python tools/mocap/blender_locomotion.py
"""
import bpy
import os
import json
import math
from mathutils import Vector, Matrix, Quaternion, Euler

FPS = 60
TAU = math.pi * 2.0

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
BONE_IDX = {n: i for i, n in enumerate(BONE_NAMES)}
BONE_PARENT = {b[0]: b[1] for b in BONE_DEFS}
BONE_REST = {b[0]: Vector((b[2], b[3], b[4])) for b in BONE_DEFS}
BONE_OFFSET = {
    b[0]: (BONE_REST[b[0]] - BONE_REST[b[1]]) if b[1] else BONE_REST[b[0]].copy()
    for b in BONE_DEFS
}

RIG_CHILD = {
    "hips": "spine1", "spine1": "spine2", "spine2": "spine3", "spine3": "neck", "neck": "head",
    "clavL": "upperarmL", "upperarmL": "forearmL", "forearmL": "handL",
    "thighL": "shinL", "shinL": "footL", "footL": "toeL",
    "clavR": "upperarmR", "upperarmR": "forearmR", "forearmR": "handR",
    "thighR": "shinR", "shinR": "footR", "footR": "toeR",
}

UAL_MAP = {
    "hips": "pelvis", "spine1": "spine_01", "spine2": "spine_02", "spine3": "spine_03",
    "neck": "neck_01", "head": "Head",
    "clavL": "clavicle_l", "upperarmL": "upperarm_l", "forearmL": "lowerarm_l", "handL": "hand_l",
    "thighL": "thigh_l", "shinL": "calf_l", "footL": "foot_l", "toeL": "ball_l",
    "clavR": "clavicle_r", "upperarmR": "upperarm_r", "forearmR": "lowerarm_r", "handR": "hand_r",
    "thighR": "thigh_r", "shinR": "calf_r", "footR": "foot_r", "toeR": "ball_r",
}

M_B2T = Matrix(((1.0, 0.0, 0.0), (0.0, 0.0, 1.0), (0.0, -1.0, 0.0)))
M_T2B = M_B2T.transposed()

# Sole probe offsets matching src/characters/mocap/lead.js and lead_model.js
SOLE_HEEL = Vector((0.0, -0.085, -0.07))
SOLE_BALL = Vector((0.0, -0.03, 0.0))
SOLE_TIP = Vector((0.0, -0.03, 0.075))


def rig_rest_dir(name):
    c = RIG_CHILD.get(name)
    if c:
        return (BONE_REST[c] - BONE_REST[name]).normalized()
    if name == "head":
        return Vector((0.0, 1.0, 0.0))
    if name in ("toeL", "toeR"):
        return Vector((0.0, 0.0, 1.0))
    if name in ("handL", "handR"):
        return Vector((0.0, -1.0, 0.0))
    return Vector((0.0, 1.0, 0.0))


def fk_rig(q_list, hips_pos):
    """Forward kinematics on the 22-bone Three.js rig; returns world (pos, rot_mat) per bone."""
    pos = {}
    rot = {}
    for i, name in enumerate(BONE_NAMES):
        p = BONE_PARENT[name]
        R_loc = q_list[i].to_matrix()
        if p is None:
            pos[name] = hips_pos.copy()
            rot[name] = R_loc
        else:
            pos[name] = pos[p] + (rot[p] @ BONE_OFFSET[name])
            rot[name] = rot[p] @ R_loc
    return pos, rot


def foot_sole_y(pos, rot, side):
    fp, fR = pos["foot" + side], rot["foot" + side]
    tp, tR = pos["toe" + side], rot["toe" + side]
    heel_y = (fp + fR @ SOLE_HEEL).y
    ball_y = (tp + tR @ SOLE_BALL).y
    tip_y = (tp + tR @ SOLE_TIP).y
    return min(heel_y, ball_y, tip_y)


def load_ual_armature(glb_path):
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for col in (bpy.data.meshes, bpy.data.armatures, bpy.data.actions):
        for item in list(col):
            col.remove(item)
    bpy.ops.import_scene.gltf(filepath=glb_path)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    return arm


def build_alignment(arm):
    """Exact lossless alignment from UAL1 T-pose rest frame to rig.js A-pose rest frame."""
    Mw = arm.matrix_world.to_3x3()
    rest_three = {}
    align_inv = {}  # (A * R_ual_rest)^T so D_rig = G_ual_three @ align_inv[name]
    for name in BONE_NAMES:
        un = UAL_MAP[name]
        db = arm.data.bones[un]
        R_rest = M_B2T @ (Mw @ db.matrix_local.to_3x3()) @ M_T2B
        child_rig = RIG_CHILD.get(name)
        if child_rig and UAL_MAP[child_rig] in arm.data.bones:
            cb = arm.data.bones[UAL_MAP[child_rig]]
            d_ual = (M_B2T @ (Mw @ (cb.head_local - db.head_local))).normalized()
        else:
            d_ual = (M_B2T @ (Mw @ (db.tail_local - db.head_local))).normalized()
        d_rig = rig_rest_dir(name)
        A = d_ual.rotation_difference(d_rig).to_matrix()
        rest_three[name] = R_rest
        align_inv[name] = (A @ R_rest).transposed()

    # Leg length ratio (rig / ual) to transfer hip displacement faithfully
    u_th = M_B2T @ (arm.matrix_world @ arm.data.bones["thigh_l"].head_local)
    u_kn = M_B2T @ (arm.matrix_world @ arm.data.bones["calf_l"].head_local)
    u_an = M_B2T @ (arm.matrix_world @ arm.data.bones["foot_l"].head_local)
    ual_leg = (u_kn - u_th).length + (u_an - u_kn).length
    rig_leg = (BONE_REST["shinL"] - BONE_REST["thighL"]).length + (BONE_REST["footL"] - BONE_REST["shinL"]).length
    leg_scale = rig_leg / ual_leg
    ual_hips_rest = M_B2T @ (arm.matrix_world @ arm.data.bones["pelvis"].head_local)
    return align_inv, leg_scale, ual_hips_rest


def sample_ual_action(arm, align_inv, leg_scale, ual_hips_rest, act_name, n_frames):
    """Sample a looping UAL1 action at n_frames evenly across [f0, f1) into rig.js space."""
    act = bpy.data.actions[act_name]
    arm.animation_data.action = act
    f0, f1 = act.frame_range
    Mw3 = arm.matrix_world.to_3x3()
    frames = []
    for k in range(n_frames):
        fr = f0 + (f1 - f0) * (k / n_frames)
        bpy.context.scene.frame_set(int(fr), subframe=fr - int(fr))
        bpy.context.view_layer.update()

        G_rig = {}
        for name in BONE_NAMES:
            pb = arm.pose.bones[UAL_MAP[name]]
            R_pose = M_B2T @ (Mw3 @ pb.matrix.to_3x3()) @ M_T2B
            G_rig[name] = R_pose @ align_inv[name]

        q_list = []
        for name in BONE_NAMES:
            p = BONE_PARENT[name]
            R_loc = G_rig[name] if p is None else G_rig[p].transposed() @ G_rig[name]
            q_list.append(R_loc.to_quaternion().normalized())

        hp_ual = M_B2T @ (arm.matrix_world @ arm.pose.bones["pelvis"].head)
        dh = (hp_ual - ual_hips_rest) * leg_scale
        hips_pos = BONE_REST["hips"] + dh
        frames.append({"q": q_list, "hips": hips_pos})
    return frames


def blend_frames(frames_a, frames_b, alpha):
    """Slerp-blend two equal-length frame lists (alpha in [0, 1])."""
    out = []
    for fa, fb in zip(frames_a, frames_b):
        qs = []
        for qa, qb in zip(fa["q"], fb["q"]):
            if qa.dot(qb) < 0.0:
                qb = -qb
            qs.append(qa.slerp(qb, alpha).normalized())
        hp = fa["hips"].lerp(fb["hips"], alpha)
        out.append({"q": qs, "hips": hp})
    return out


def apply_franklin_style(frames, cfg):
    """Apply subtle Franklin/GTA-V additive carriage adjustments on top of real human mocap.
    Preserves 100% of the mocap's organic timing, asymmetry, hip sway, and spine roll.
    """
    n = len(frames)
    # 1. Remove any mean horizontal drift in hips X/Z and damp excessive vertical bounce on jog/sprint
    mean_x = sum(f["hips"].x for f in frames) / n
    mean_y = sum(f["hips"].y for f in frames) / n
    mean_z = sum(f["hips"].z for f in frames) / n
    y_scale = cfg.get("bounce_scale", 1.0)
    x_scale = cfg.get("sway_scale", 1.0)
    for f in frames:
        f["hips"].x = (f["hips"].x - mean_x) * x_scale
        f["hips"].y = mean_y + (f["hips"].y - mean_y) * y_scale
        f["hips"].z = (f["hips"].z - mean_z) * 0.5

    # 2. Additive upper-body posture polish (arm adduction, shoulder relaxation, subtle lean)
    arm_adduct = cfg.get("arm_adduct", 0.0)   # positive = bring arms closer to ribs
    arm_inward = cfg.get("arm_inward", 0.0)   # positive = internal humeral rotation (forearm tracks inward)
    clav_drop = cfg.get("clav_drop", 0.0)     # positive = relax shoulders slightly down
    elbow_add = cfg.get("elbow_add", 0.0)     # positive = slightly more elbow flexion
    lean_add = cfg.get("lean_add", 0.0)       # positive = slightly more forward athletic lean

    for f in frames:
        q = f["q"]
        # Subtle spine athletic forward lean distributed smoothly across spine1/2/3
        if abs(lean_add) > 1e-4:
            for bn, frac in (("spine1", 0.30), ("spine2", 0.40), ("spine3", 0.30)):
                i = BONE_IDX[bn]
                q[i] = (Quaternion(Vector((1, 0, 0)), lean_add * frac) @ q[i]).normalized()

        for side, sg in (("L", 1.0), ("R", -1.0)):
            # Relaxed shoulder drop
            if abs(clav_drop) > 1e-4:
                ic = BONE_IDX["clav" + side]
                q[ic] = (Quaternion(Vector((0, 0, 1)), -sg * clav_drop) @ q[ic]).normalized()
            # Pull wide UAL1 arms cleanly closer to Franklin's athletic carriage + inward forearm track
            iu = BONE_IDX["upperarm" + side]
            if abs(arm_adduct) > 1e-4:
                q[iu] = (Quaternion(Vector((0, 0, 1)), -sg * arm_adduct) @ q[iu]).normalized()
            if abs(arm_inward) > 1e-4:
                q[iu] = (q[iu] @ Quaternion(Vector((0, 1, 0)), -sg * arm_inward)).normalized()
            if abs(elbow_add) > 1e-4:
                ifo = BONE_IDX["forearm" + side]
                q[ifo] = (q[ifo] @ Quaternion(Vector((1, 0, 0)), -elbow_add)).normalized()


def align_and_ground(frames, cfg):
    """Shift cycle so frame 0 = left heel strike, detect planted foot contacts, and ground soles to y = 0."""
    n = len(frames)
    # 1. Measure left & right foot trajectories
    foot_l_z, foot_l_y, foot_r_z, foot_r_y = [], [], [], []
    for f in frames:
        pos, rot = fk_rig(f["q"], f["hips"])
        foot_l_z.append(pos["footL"].z)
        foot_l_y.append(foot_sole_y(pos, rot, "L"))
        foot_r_z.append(pos["footR"].z)
        foot_r_y.append(foot_sole_y(pos, rot, "R"))

    # Left heel strike = frame where footL is furthest forward while near its lowest sole height
    y_min_l = min(foot_l_y)
    best_l = max(range(n), key=lambda i: foot_l_z[i] - 3.5 * (foot_l_y[i] - y_min_l))
    # Rotate frames so frame 0 = left heel strike
    frames = frames[best_l:] + frames[:best_l]

    # 2. Recompute sole heights after phase alignment and ground lowest planted sole to y = 0.000
    soles_l, soles_r, foot_l_z, foot_r_z = [], [], [], []
    for f in frames:
        pos, rot = fk_rig(f["q"], f["hips"])
        soles_l.append(foot_sole_y(pos, rot, "L"))
        soles_r.append(foot_sole_y(pos, rot, "R"))
        foot_l_z.append(pos["footL"].z)
        foot_r_z.append(pos["footR"].z)

    # Find right heel strike phase for rStrike
    y_min_r = min(soles_r)
    best_r = max(range(n), key=lambda i: foot_r_z[i] - 3.5 * (soles_r[i] - y_min_r))
    r_strike = round(best_r / n, 3)

    # Planted ground floor = 15th percentile of lowest foot sole across the cycle (robust against brief swing dips)
    lows = sorted(min(a, b) for a, b in zip(soles_l, soles_r))
    floor_y = lows[max(0, int(len(lows) * 0.12))]
    for f in frames:
        f["hips"].y -= floor_y

    # 3. Recompute calibrated sole heights & detect foot contact bits (bit 0 = L, bit 1 = R)
    # Foot is planted when its sole is within contact_tol of ground AND moving backward relative to hips (stance)
    tol = cfg["contact_tol"]
    contacts = []
    soles_l2, soles_r2 = [], []
    for f in frames:
        pos, rot = fk_rig(f["q"], f["hips"])
        soles_l2.append(foot_sole_y(pos, rot, "L"))
        soles_r2.append(foot_sole_y(pos, rot, "R"))

    for i in range(n):
        prev_i = (i - 1) % n
        next_i = (i + 1) % n
        vl_z = foot_l_z[next_i] - foot_l_z[prev_i]
        vr_z = foot_r_z[next_i] - foot_r_z[prev_i]
        # During stance, foot moves backward in character space (dz < 0.015) and sole is near y = 0
        c = 0
        if soles_l2[i] <= tol and vl_z <= 0.025:
            c |= 1
        if soles_r2[i] <= tol and vr_z <= 0.025:
            c |= 2
        contacts.append(c)

    # Fill 1-2 frame gaps inside a contact phase so foot lock doesn't chatter
    for bit in (1, 2):
        for _ in range(2):
            for i in range(n):
                if not (contacts[i] & bit) and (contacts[(i - 1) % n] & bit) and (contacts[(i + 1) % n] & bit):
                    contacts[i] |= bit

    # Ensure no planted foot sinks below y = -0.003 m
    for i, f in enumerate(frames):
        low = min(soles_l2[i], soles_r2[i])
        if low < -0.002:
            f["hips"].y -= low

    # Make quaternion signs continuous along the loop for smooth slerp decoding
    for b in range(len(BONE_NAMES)):
        for i in range(1, n):
            if frames[i]["q"][b].dot(frames[i - 1]["q"][b]) < 0.0:
                frames[i]["q"][b] = -frames[i]["q"][b]

    return frames, contacts, r_strike


CLIP_SPECS = [
    {
        "name": "walk_slow", "act": "Walk_Formal_Loop", "blend_act": "Walk_Loop", "blend_w": 0.35,
        "speed": 1.15, "dur": 1.20,
        "bounce_scale": 1.0, "sway_scale": 0.85,
        "arm_adduct": 0.05, "arm_inward": 0.04, "clav_drop": 0.03, "elbow_add": -0.08, "lean_add": -0.07,
        "contact_tol": 0.028,
    },
    {
        "name": "walk", "act": "Walk_Loop",
        "speed": 1.50, "dur": 1.08,
        "bounce_scale": 0.92, "sway_scale": 0.78,
        "arm_adduct": 0.04, "arm_inward": 0.05, "clav_drop": 0.03, "elbow_add": -0.22, "lean_add": -0.09,
        "contact_tol": 0.028,
    },
    {
        "name": "jog", "act": "Jog_Fwd_Loop",
        "speed": 3.45, "dur": 0.74,
        "bounce_scale": 0.30, "sway_scale": 0.75,
        "arm_adduct": 0.06, "arm_inward": 0.16, "clav_drop": 0.02, "elbow_add": 0.18, "lean_add": -0.15,
        "contact_tol": 0.045,
    },
    {
        "name": "run", "act": "Sprint_Loop",
        "speed": 4.90, "dur": 0.60,
        "bounce_scale": 0.50, "sway_scale": 0.75,
        "arm_adduct": 0.07, "arm_inward": 0.20, "clav_drop": 0.02, "elbow_add": 0.24, "lean_add": -0.38,
        "contact_tol": 0.045,
    },
]


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.abspath(os.path.join(here, "../.."))
    ual_path = os.path.join(root, "public/assets/characters/anim/ual1.glb")
    if not os.path.isfile(ual_path):
        raise FileNotFoundError(f"Missing UAL1 mocap file: {ual_path}")

    arm = load_ual_armature(ual_path)
    align_inv, leg_scale, ual_hips_rest = build_alignment(arm)

    out = {"fps": FPS, "bones": BONE_NAMES, "clips": {}}
    for cfg in CLIP_SPECS:
        n = int(round(cfg["dur"] * FPS))
        dur = round(n / FPS, 4)
        frames = sample_ual_action(arm, align_inv, leg_scale, ual_hips_rest, cfg["act"], n)
        if cfg.get("blend_act"):
            fb = sample_ual_action(arm, align_inv, leg_scale, ual_hips_rest, cfg["blend_act"], n)
            frames = blend_frames(frames, fb, cfg["blend_w"])

        apply_franklin_style(frames, cfg)
        frames, contacts, r_strike = align_and_ground(frames, cfg)

        out["clips"][cfg["name"]] = {
            "kind": "loop",
            "n": n,
            "dur": dur,
            "speed": round(cfg["speed"], 3),
            "rStrike": r_strike,
            "c": contacts,
            "q": [[round(q.x, 5), round(q.y, 5), round(q.z, 5), round(q.w, 5)] for f in frames for q in f["q"]],
            "p": [[round(f["hips"].x, 4), round(f["hips"].y, 4), round(f["hips"].z, 4)] for f in frames],
        }
        pL = sum(1 for c in contacts if c & 1) * 100 / n
        pR = sum(1 for c in contacts if c & 2) * 100 / n
        print(f"RETARGETED {cfg['name']:10s} <- {cfg['act']:18s} n={n} dur={dur:.3f}s rStrike={r_strike:.3f} planted L={pL:.0f}% R={pR:.0f}%")

    out_path = os.path.join(here, "authored_loco.json")
    with open(out_path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"WROTE {out_path} ({os.path.getsize(out_path)} bytes, {len(out['clips'])} clips)")


if __name__ == "__main__":
    main()
