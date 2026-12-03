"""Fit the new outfit (the Hunyuan shape, unwrapped and textured by project_views.py) onto Kofi's rig and write a hero
model the game loads as it is: the same skeleton, the same head, hair, eyes and hands, the outfit as kofi_cloth.

Runs in Blender (5.x), headless:
  blender -b --factory-startup --python tools/kofi_v2/fit_rig.py -- tools/kofi_v2/src/kofi_base.glb \
      tools/kofi_v2/src/kofi_base.json tools/kofi_v2/build/hy_uv.glb tools/kofi_v2/build/hy_skin.npy tools/kofi_v2/build

Inputs: src/kofi_base.glb and src/kofi_base.json (the hero export the outfit replaced, and its hero.json, kept
unchanged: md5 8321f371cfef09519a6200ada37ba58d and c75d2f6e4903c513b836b7a3fe3379ed), build/hy_uv.glb
(project_views.py) and build/hy_skin.npy (material_ids.py: where the drawing shows skin). Outputs in the build folder:
kofi.glb, hero.json (hero_info), fit_report.json and fit_joints.png (the joints found on the shape, for review). The
outfit's textures are written by cloth_maps.py.

Steps:
1. Scale the shape to Kofi's height (the top of his hair in kofi_base) with the soles on the ground.
2. Find its joints. The shape stands in a loose A pose: the arms and legs are found as the separate parts of
   horizontal slices, and a straight line is fitted through the middle of each limb. Joints are placed on those lines
   at the rig's own bone lengths (the lengths in kofi_base), measured from the fingertips (arms) and the ankle height
   (legs). The shoulder joints and the base of the neck are measured against kofi_base's jacket (shoulder_joint,
   neck_base_dz); the spine is the rig's, stretched to the shape's hips and the base of its neck.
3. Skin the shape to a skeleton at those joints (Blender's automatic weights), then pose that skeleton so every bone
   lies on the rig's rest bone (each bone moved to the rig joint and turned and stretched to the next one) and apply
   the pose. The shape is then in the rig's rest pose and carries weights named after the rig's bones.
3b. Reshape it to the lead's build (SHOULDERS, HIPS): spread the shoulders sideways and draw the hips in.
4. Cut the shape's own hands, head and neck away (Kofi's hands and head stay; the neck wherever the drawing shows
   skin above NECK_FROM), smooth the neck opening's edge and draw the collar in round his neck (fit_opening), and make
   the two lower levels of detail. Of kofi_body only
   the hands stay (the outfit covers the rest); his neck is made new for each level, one surface from the head's lower
   edge down into the outfit's neck opening (build_neck).
5. Write kofi.glb: the rig, kofi_head, kofi_hair, kofi_eyes, kofi_fur unchanged; kofi_body cut; kofi_cloth the new
   outfit. The old kofi_cloth and kofi_jacket are left out (the new outfit has the jacket on). Write hero.json.

Deterministic: no random choices; Blender's automatic weights and decimation are deterministic for the same input.
Fails loudly when a limb cannot be found or when vertices are left without weights.
"""
import heapq
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

# Blender's frame after glTF import: Z up, the front faces -Y, +X is his left.
MAIN_BONES = ["hips", "spine1", "spine2", "spine3", "neck", "head",
              "clavL", "upperarmL", "forearmL", "handL", "clavR", "upperarmR", "forearmR", "handR",
              "thighL", "shinL", "footL", "toeL", "thighR", "shinR", "footR", "toeR"]
# the joint each bone points at (bones at the end of a chain point along their parent's direction)
TAIL_OF = {"hips": "spine1", "spine1": "spine2", "spine2": "spine3", "spine3": "neck", "neck": "head",
           "clavL": "upperarmL", "upperarmL": "forearmL", "forearmL": "handL",
           "clavR": "upperarmR", "upperarmR": "forearmR", "forearmR": "handR",
           "thighL": "shinL", "shinL": "footL", "footL": "toeL",
           "thighR": "shinR", "shinR": "footR", "footR": "toeR"}
END_LEN = {"head": 0.15, "handL": 0.08, "handR": 0.08, "toeL": 0.05, "toeR": 0.05}  # DESIGN: display length only
HAND_BONES = {"handL", "handR"} | {f"{f}{s}{i}{j}" for f, s in (("f", "L"), ("f", "R")) for i in range(4) for j in range(3)} \
    | {f"t{s}{j}" for s in "LR" for j in range(3)}

SLAB = 0.008          # half height of a horizontal slice (m)
X_GAP = 0.025         # a gap this wide in x separates two parts of a slice (the shape has about 1 cm between vertices)
ARM_OUT = 0.22        # |x| beyond which a separate part of a slice is an arm (the hips are 0.20 wide each side)
LEG_FIT = (0.15, 0.60)  # heights where the legs are separate and straight (above the boots, below the crotch)
ARM_FIT_ABOVE_TIP = 0.16  # the arm line is fitted from this far above the fingertips (above the hand) ...
ARM_FIT_BELOW_PIT = 0.03  # ... to this far below the armpit (where the sleeve joins the body)
WRIST_CUT = 0.015     # DESIGN: the cuff reaches 1.5 cm past the wrist joint, over the base of Kofi's own hand
NECK_FROM = 1.40      # the neck: above this height and ...
NECK_R = 0.09         # ... within this distance of the neck joint's vertical line (DESIGN: Kofi's neck is about 6 cm across
                      # each way; the jacket's shoulders start further out). There the shape's surface on or inside
NECK_TOL = 0.012      # Kofi's skin ("on": within this distance; the collar stands further off) gives way to his neck.
COLLAR_TOP = 1.49     # DESIGN: nothing of the shape stays above this height within COLLAR_R of the neck joint's vertical
COLLAR_R = 0.11       # line: Kofi's chin is at 1.52 and his jaw a little higher; the shape's neck stood 3-4 cm off his
                      # at the sides up to 1.54 and its nape reached 1.57, a sleeve round his jaw (measured 2026-12-02,
                      # the collar's radius from that line: 0.09-0.10 in front and at the sides at 1.48)
OPENING_R = 0.16      # the neck opening: the outfit's open edge above NECK_FROM - OPENING_BELOW within this of the neck
OPENING_BELOW = 0.05  # joint's vertical line (the cuts leave it 2-4 cm off his neck at the back and sides)
EDGE_RELAX = 6        # DESIGN: smoothing passes over the opening's edge (the cuts left it jagged, ~1 cm zigzags)
NECK_SIDE = 0.062     # m: Kofi's neck to each side of the neck joint's vertical line, at the head's lower edge (head_rim)
COLLAR_FIT = 0.086    # m from the neck joint's vertical line: the opening's edge is drawn in to this where it lies further
                      # out. The concept's back view (concept-art/lead-v2/02_turnaround.png) has the collar's inner edge
                      # 1.4 times as wide as the neck (97 px to 70 px): 1.4 x NECK_SIDE. The cuts left the edge 0.081 out at the back, 0.092 in front (the tee) and
                      # 0.11-0.13 at the sides (measured 2026-12-02): his skin fanned out over his shoulders to meet it.
COLLAR_LIFT = 0.025   # DESIGN: m the edge is raised at the back, half that at the sides, none in front (the concept's
                      # side view: the collar stands to about the chin's height at the back and falls to the lapels)
COLLAR_SPREAD = 0.10  # DESIGN: m over the surface from the edge across which the pull and the lift fade out (smoothstep;
                      # the leather there stretches by at most 1.5 x the pull / this, 67 % at the sides)
# Kofi's neck (build_neck), from the head's lower edge into the neck opening:
NECK_GRID = ((1, 10), (1, 6), (0, 4))  # DESIGN, per level of detail: columns added between two of the head edge's
                      # vertices, and rows of the curve from the head to the opening
NECK_HANDLE = 0.5     # DESIGN: the curve's handles, as a fraction of the distance from the head's edge to the opening
NECK_SLOPE = 30.0     # DESIGN: degrees below horizontal at which the skin runs into the opening (the slope of the
                      # trapezius from the neck to the shoulder)
NECK_TUCK = (0.003, 0.02)  # m: the skin passes this far inside the opening's edge, and goes on this far down under it
NECK_SKIN_UV = ((0.352, 0.844), (0.430, 0.922))  # kofi_body_albedo's own neck (1024 px: x 360-440, y 80-160), one even
                      # skin colour: sRGB (93, 57, 40), per channel std < 1; the head's edge is (94, 59, 40) at the nape
                      # and (83, 52, 35) at the sides (under the chin, its painted shadow, (66, 41, 29)); flat normals
SEAM_GAP = 0.0025    # m: kofi_head's open-edge vertices this close are one place: its UV seam, on the mirror line from
                      # the nape over the crown, is left open (at the nape its sides are 0.2 mm apart in kofi_head_2;
                      # the lower edge's own vertices are 7 mm or more apart)
WELD = 1e-6           # m: the shape's vertices split at UV seams by the glTF import are joined again
HEAD_ABOVE = 1.57     # DESIGN: everything of the shape above this height is its head (the collar ends below)
NECK_BASE_X = (0.10, 0.11, 0.12)  # m out from the middle: the shoulder line just outside the neck (Kofi's neck is
                      # NECK_SIDE to each side; the shape's own neck stands out to 0.09, measured 2026-12-02)
NECK_BASE_Y = 0.04    # m front to back of the neck joint: the part of the shoulder line measured there
# Build (step 3b). Measured on the fitted shape (2026-12-02): 0.552 m across the deltoids and 0.394 m across the hips
# and the jacket's hem (with its shoulder joints placed against kofi_body, shoulder_joint, it was 0.474 across the
# deltoids: pear-shaped). An average man (ANSUR II, 2012) is 0.51 across the deltoids and 0.36 across the hips; the
# lead is built like an athlete.
SHOULDERS = 0.55      # DESIGN: m across the deltoids, jacket on (an athletic 0.53 and the leather)
HIPS = 0.35           # DESIGN: m across the hips, jeans and the jacket's hem on
SHOULDER_BAND = (1.10, 1.28, 1.44, 1.56)  # heights: the widening fades in from the first, is full between the middle two
                                          # (the deltoids, the armpits to the top of the shoulder) and fades out by the last
SHOULDER_FROM = 0.10  # m from the middle: only what lies further out is spread (lats, deltoids, the outside of the upper
                      # arms), so the neck stays and the arms thicken at the top rather than move off their bones
DELTOID_BAND = (1.30, 1.38, 1.44, 1.56)   # the sleeves' own band (arm vertices): the deltoid, from where it attaches,
                      # half way down the upper arm (shoulder joint 1.445, elbow 1.155 in kofi_base), to the top of the
                      # shoulder. With SHOULDER_BAND the widening reached the elbow: spread 0.28, it swelled the upper
                      # sleeve from 0.129 to 0.160 m across at 1.22 (measured 2026-12-02)
HIP_BAND = (0.65, 0.85, 1.05, 1.15)       # the hips and the jacket's hem, fading out to mid-thigh and the waist
ARM_BONES = ("upperarmL", "upperarmR", "forearmL", "forearmR", "handL", "handR")
MIN_ISLAND = 40       # loose pieces left by the cuts with fewer faces than this are removed
LOD_TRIS = (20000, 6000, 2400)  # DESIGN: the outfit's triangle budget per level (the old cloth + jacket: 20.7k, 5.9k, 2.4k)


def fail(msg):
    raise SystemExit(f"fit_rig: {msg}")


def import_glb(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(path), bone_heuristic="BLENDER")
    return [o for o in bpy.data.objects if o not in before]


def verts_world(o):
    mw = o.matrix_world
    return np.array([tuple(mw @ v.co) for v in o.data.vertices])


def apply_transforms(o):
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def slice_parts(V, z):
    """The parts of the horizontal slice at height z, left to right, as arrays of points."""
    P = V[np.abs(V[:, 2] - z) < SLAB]
    if len(P) == 0:
        return []
    P = P[np.argsort(P[:, 0], kind="stable")]
    cut = np.where(np.diff(P[:, 0]) > X_GAP)[0] + 1
    return np.split(P, cut)


def fit_line(zs, xy):
    """x(z) and y(z) as straight lines; returns a point at z = 0 and the unit direction pointing up."""
    zs = np.asarray(zs)
    bx, ax = np.polyfit(zs, xy[:, 0], 1)
    by, ay = np.polyfit(zs, xy[:, 1], 1)
    d = Vector((bx, by, 1.0)).normalized()
    return Vector((ax, ay, 0.0)), d


def point_at_z(p0, d, z):
    return p0 + d * (z / d.z)


# ---- 1. inputs ----------------------------------------------------------------------------------------------------
def load_base(path):
    objs = import_glb(path)
    rig = next((o for o in objs if o.type == "ARMATURE"), None)
    if rig is None or rig.matrix_world != Matrix.Identity(4):
        fail(f"{path}: expected one armature with an identity transform")
    meshes = {o.name: o for o in objs if o.type == "MESH" and o.name.startswith("kofi_")}
    for o in objs:
        if o.type == "MESH" and not o.name.startswith("kofi_"):
            bpy.data.objects.remove(o)  # the importer's bone display shape
    joints = {b.name: Vector(b.head_local) for b in rig.data.bones}
    return rig, meshes, joints


def load_shape(path, top):
    objs = [o for o in import_glb(path) if o.type == "MESH"]
    if len(objs) != 1:
        fail(f"{path}: expected one mesh, found {len(objs)}")
    o = objs[0]
    o.name = "outfit"
    apply_transforms(o)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)  # the export splits every corner; weights need one mesh
    for f in bm.faces:
        f.smooth = True  # the shape comes flat-shaded: faceted, and every corner a separate vertex in the export
    bm.to_mesh(o.data)
    bm.free()
    V = verts_world(o)
    s = top / (V[:, 2].max() - V[:, 2].min())
    o.data.transform(Matrix.Translation((0, 0, -V[:, 2].min() * s)) @ Matrix.Scale(s, 4))
    return o, s


# ---- 2. joints of the shape -------------------------------------------------------------------------------------
def hand_length(base_body, joints):
    """Height from Kofi's fingertips to his wrist joint, from the hand-weighted vertices of kofi_body."""
    o = base_body
    names = {g.index: g.name for g in o.vertex_groups}
    zs = []
    for v in o.data.vertices:
        if v.co.x > 0 and any(names[g.group] in HAND_BONES and g.weight > 0.5 for g in v.groups):
            zs.append((o.matrix_world @ v.co).z)
    if not zs:
        fail("kofi_body has no vertices weighted to the left hand")
    return joints["handL"].z - min(zs)


def mid_y(P, z):
    """Middle, front to back, of the body's slice at height z (within 10 cm of the centre line)."""
    Q = P[(np.abs(P[:, 2] - z) < SLAB) & (np.abs(P[:, 0]) < 0.1)]
    return 0.5 * (Q[:, 1].min() + Q[:, 1].max())


def shoulder_joint(V, BV, JV, rj, side, sgn):
    """The shoulder joint, placed against the shape's own shoulder as the rig's is against kofi_base's jacket (JV): as
    far below the top of the shoulder and as far in from its outer side; and as far forward of the middle of the chest
    as the rig's is of Kofi's (BV: kofi_body, kofi_cloth and kofi_head). The shape wears a jacket, and kofi_body is too
    sparse at the shoulder to measure (MakeHuman removed his skin under the clothes): at the joint's height it put his
    outer side 1.4 cm inside the joint, so the shape's joint was set outside its own shoulder and, posed, its shoulders
    lay 6 cm in and 2-5 cm low (measured 2026-12-02): narrow and sloping."""
    j = rj["upperarm" + side]

    def top_at(P, x):
        Q = P[np.abs(P[:, 0] - x) < 0.01]
        return Q[:, 2].max()

    def outer_at(P, z):
        Q = P[np.abs(P[:, 2] - z) < SLAB]
        return (sgn * Q[:, 0]).max()

    z = j.z + (top_at(V, j.x) - top_at(JV, j.x))
    x = sgn * (outer_at(V, z) - (outer_at(JV, j.z) - sgn * j.x))
    y = mid_y(V, z) + (j.y - mid_y(BV, j.z))
    return Vector((x, y, z))


def neck_base_dz(V, BV, JV, rj):
    """How much higher the shape's shoulder line lies just outside the neck (NECK_BASE_X, both sides) than kofi_base's
    jacket's (JV). The neck joint and the clavicles' inner ends are placed this much above the rig's, and the spine is
    stretched to that neck joint. The shape's shoulders slope more than the jacket's: just outside the neck the two lines
    are within 1 cm, at the shoulder joints the shape's is 5 cm lower (measured 2026-12-02). Stretched to the shoulder
    joints instead, the posed shape stood 6 cm too high at the neck: the collar's sides rode up to 1.56-1.58 m and his
    neck looked short; and the clavicles, moved up whole with the shoulders, lifted the base of the neck with them."""
    ny_s = mid_y(V, rj["neck"].z) + (rj["neck"].y - mid_y(BV, rj["neck"].z))

    def line(P, ny, what):
        tops = []
        for x in NECK_BASE_X:
            for sgn in (1.0, -1.0):
                Q = P[(np.abs(sgn * P[:, 0] - x) < SLAB) & (np.abs(P[:, 1] - ny) < NECK_BASE_Y) & (P[:, 2] < HEAD_ABOVE)]
                if len(Q) == 0 or Q[:, 2].max() > HEAD_ABOVE - 0.01:
                    fail(f"{what}: no shoulder line below the head at |x| {x} on the {'left' if sgn > 0 else 'right'}; "
                         f"is NECK_BASE_X outside the neck?")
                tops.append(Q[:, 2].max())
        return float(np.mean(tops))
    return line(V, ny_s, "shape") - line(JV, rj["neck"].y, "kofi_jacket")


def find_joints(V, BV, JV, rj, hand_len):
    J = {}
    bl = {b: (rj[TAIL_OF[b]] - rj[b]).length for b in TAIL_OF}
    report = {}
    for side, sgn in (("L", 1.0), ("R", -1.0)):
        # arm: the outermost part of each slice on this side, where it is separate from the body
        rows = []
        for z in np.arange(0.5, 1.4, 0.01):
            parts = slice_parts(V, z)
            if len(parts) < 2:
                continue
            outer = parts[-1] if sgn > 0 else parts[0]
            inner_edge = outer[:, 0].min() if sgn > 0 else -outer[:, 0].max()
            if inner_edge > ARM_OUT:
                rows.append((z, outer))
        if len(rows) < 10:
            fail(f"arm {side}: found in only {len(rows)} slices; is the shape in an A pose?")
        tip = min(r[1][:, 2].min() for r in rows)
        pit = max(r[0] for r in rows)
        fit = [(z, p[:, :2].mean(0)) for z, p in rows if tip + ARM_FIT_ABOVE_TIP <= z <= pit - ARM_FIT_BELOW_PIT]
        p0, d = fit_line([f[0] for f in fit], np.array([f[1] for f in fit]))  # the forearm: the elbow is bent
        wrist = point_at_z(p0, d, tip + hand_len)
        sh = shoulder_joint(V, BV, JV, rj, side, sgn)
        # the elbow is on the forearm line, where it splits shoulder to wrist in the rig's proportion:
        # |sh - (wrist + d t)| = r t, a quadratic in t
        r = bl["upperarm" + side] / bl["forearm" + side]
        w = sh - wrist
        qa, qb, qc = 1.0 - r * r, -2.0 * d.dot(w), w.dot(w)
        t = max((-qb + sg * math.sqrt(qb * qb - 4 * qa * qc)) / (2 * qa) for sg in (1.0, -1.0))
        J["hand" + side] = wrist
        J["forearm" + side] = wrist + d * t
        J["upperarm" + side] = sh
        report["arm" + side] = {"fingertips_z": round(float(tip), 3), "armpit_z": round(float(pit), 3),
                                "slices_fitted": len(fit), "forearm_from_vertical_deg": round(math.degrees(math.acos(d.z)), 1),
                                "upperarm_len": round((J["forearm" + side] - sh).length, 3),
                                "forearm_len": round(t, 3)}
        # leg: the slice's points on this side, between the boots and the crotch
        rows = []
        for z in np.arange(LEG_FIT[0], LEG_FIT[1], 0.01):
            P = V[(np.abs(V[:, 2] - z) < SLAB) & (sgn * V[:, 0] > 0.0)]
            if len(P):
                rows.append((z, P[:, :2].mean(0)))
        p0, d = fit_line([r[0] for r in rows], np.array([r[1] for r in rows]))
        ankle = point_at_z(p0, d, rj["foot" + side].z)
        J["foot" + side] = ankle
        J["shin" + side] = ankle + d * bl["shin" + side]
        J["thigh" + side] = J["shin" + side] + d * bl["thigh" + side]
        J["toe" + side] = ankle + (rj["toe" + side] - rj["foot" + side])
        report["leg" + side] = {"angle_from_vertical_deg": round(math.degrees(math.acos(d.z)), 1)}
    hip_mid_r = (rj["thighL"] + rj["thighR"]) / 2
    J["hips"] = (J["thighL"] + J["thighR"]) / 2 + (rj["hips"] - hip_mid_r)
    dz = neck_base_dz(V, BV, JV, rj)
    k = (rj["neck"].z + dz - J["hips"].z) / (rj["neck"].z - rj["hips"].z)
    for b in ("spine1", "spine2", "spine3", "neck", "head"):
        # heights stretched between the hips and the base of the neck; front to back, as far from the middle of the
        # body as the rig's joint is from the middle of Kofi's (the shape holds its neck further back than Kofi does)
        z = J["hips"].z + (rj[b].z - rj["hips"].z) * k
        J[b] = Vector((rj[b].x, mid_y(V, z) + (rj[b].y - mid_y(BV, rj[b].z)), z))
    for side in "LR":
        # the inner end at the base of the neck, as the neck joint; posed, the clavicle turns up to the shoulder joint
        c = rj["clav" + side]
        J["clav" + side] = Vector((c.x, mid_y(V, c.z + dz) + (c.y - mid_y(BV, c.z)), c.z + dz))
    report["neck_base_dz"] = round(dz, 4)
    report["spine_stretch"] = round(k, 3)
    return J, report


# ---- 3. skin and pose ---------------------------------------------------------------------------------------------
def tail(J, b):
    if b in TAIL_OF:
        return J[TAIL_OF[b]]
    parent = {"head": "neck", "handL": "forearmL", "handR": "forearmR", "toeL": "footL", "toeR": "footR"}[b]
    return J[b] + (J[b] - J[parent]).normalized() * END_LEN[b]


def build_skeleton(J, base_rig):
    arm = bpy.data.armatures.new("fit")
    o = bpy.data.objects.new("fit", arm)
    bpy.context.scene.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode="EDIT")
    for b in MAIN_BONES:
        e = arm.edit_bones.new(b)
        e.head, e.tail = J[b], tail(J, b)
        e.roll = 0.0
    for b in MAIN_BONES:
        p = base_rig.data.bones[b].parent
        if p is not None:
            arm.edit_bones[b].parent = arm.edit_bones[p.name]
    bpy.ops.object.mode_set(mode="OBJECT")
    for b in arm.bones:
        b.inherit_scale = "NONE"
    return o


def skin(shape, skel):
    bpy.ops.object.select_all(action="DESELECT")
    shape.select_set(True)
    skel.select_set(True)
    bpy.context.view_layer.objects.active = skel
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    bare = sum(1 for v in shape.data.vertices if sum(g.weight for g in v.groups) < 1e-4)
    if bare > 0.002 * len(shape.data.vertices):
        fail(f"automatic weights left {bare} of {len(shape.data.vertices)} vertices unweighted")
    return bare


def pose_to_rig(shape, skel, J, rj):
    """Move, turn and stretch every bone onto the rig's rest bone, then apply that pose to the shape."""
    empties = []

    def empty(name, at):
        e = bpy.data.objects.new(name, None)
        e.location = at
        bpy.context.scene.collection.objects.link(e)
        empties.append(e)
        return e

    for b in MAIN_BONES:
        pb = skel.pose.bones[b]
        c = pb.constraints.new("COPY_LOCATION")
        c.target = empty("h_" + b, rj[b])
        c = pb.constraints.new("STRETCH_TO")
        c.target = empty("t_" + b, tail(rj, b))
        c.volume = "NO_VOLUME"
        c.rest_length = (tail(J, b) - J[b]).length
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = shape
    shape.select_set(True)
    mod = next(m for m in shape.modifiers if m.type == "ARMATURE")
    bpy.ops.object.modifier_apply(modifier=mod.name)
    shape.parent = None
    for e in empties:
        bpy.data.objects.remove(e)
    bpy.data.objects.remove(skel)


# ---- 3b. build ---------------------------------------------------------------------------------------------------
def band(z, b):
    """0 below b[0], rising smoothly to 1 at b[1], 1 to b[2], falling to 0 at b[3]."""
    up = np.clip((z - b[0]) / (b[1] - b[0]), 0.0, 1.0)
    down = np.clip((b[3] - z) / (b[3] - b[2]), 0.0, 1.0)
    return np.minimum(up * up * (3 - 2 * up), down * down * (3 - 2 * down))


def solve(f, lo, hi, want):
    """f increasing on [lo, hi]: the x where f(x) = want (bisection, fixed steps: deterministic)."""
    if not f(lo) <= want <= f(hi):
        fail(f"build target {want:.3f} m out of reach ({f(lo):.3f} to {f(hi):.3f})")
    for _ in range(40):
        mid = 0.5 * (lo + hi)
        lo, hi = (mid, hi) if f(mid) < want else (lo, mid)
    return 0.5 * (lo + hi)


def reshape(o):
    """Bring the shoulders to SHOULDERS (out, or a little in) and narrow the hips to HIPS (rest pose, the rig's frame). Only the surface moves:
    the skeleton is the rig's, so every animation still fits. Arm vertices (weighted to an arm bone) are widened over
    DELTOID_BAND rather than SHOULDER_BAND, and kept out of the hips' narrowing (the sleeves hang beside the hips)."""
    if o.matrix_world != Matrix.Identity(4):
        fail("the outfit must be in the rig's frame before it is reshaped")
    names = {g.index: g.name for g in o.vertex_groups}
    n = len(o.data.vertices)
    co = np.empty(n * 3)
    o.data.vertices.foreach_get("co", co)
    P = co.reshape(n, 3)
    arm = np.array([sum(g.weight for g in v.groups if names[g.group] in ARM_BONES) /
                    max(1e-9, sum(g.weight for g in v.groups)) for v in o.data.vertices])
    x, z = P[:, 0], P[:, 2]
    in_sh = (z > SHOULDER_BAND[1]) & (z < SHOULDER_BAND[2])
    in_hip = (z > HIP_BAND[1]) & (z < HIP_BAND[2]) & (arm < 0.5)
    width = lambda X, m: float(X[m].max() - X[m].min())
    ws = band(z, SHOULDER_BAND) * (1.0 - arm) + band(z, DELTOID_BAND) * arm
    out = np.sign(x) * np.maximum(0.0, np.abs(x) - SHOULDER_FROM) * ws
    wh = band(z, HIP_BAND) * (1.0 - arm)
    spread = lambda k, h: x + k * out - h * wh * x
    before = (width(x, in_sh), width(x, in_hip))
    h = solve(lambda h: -width(spread(0.0, h), in_hip), 0.0, 0.5, -HIPS)
    k = solve(lambda k: width(spread(k, h), in_sh), -0.5, 1.0, SHOULDERS)
    P[:, 0] = spread(k, h)
    o.data.vertices.foreach_set("co", P.ravel())
    o.data.update()
    return {"shoulders_m": [round(before[0], 3), round(width(P[:, 0], in_sh), 3)],
            "hips_m": [round(before[1], 3), round(width(P[:, 0], in_hip), 3)],
            "shoulder_spread": round(k, 4), "hip_narrowing": round(h, 4)}


# ---- 4. cuts and levels of detail -----------------------------------------------------------------------------------
def bvh_of(objs):
    bm = bmesh.new()
    for o in objs:
        tmp = bmesh.new()
        tmp.from_mesh(o.data)
        tmp.transform(o.matrix_world)
        me = bpy.data.meshes.new("tmp")
        tmp.to_mesh(me)
        tmp.free()
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    bm.normal_update()
    return BVHTree.FromBMesh(bm), bm


def delete_verts(o, pred):
    """Delete the vertices for which pred(position, {bone: weight}) is true."""
    names = {g.index: g.name for g in o.vertex_groups}
    bm = bmesh.new()
    bm.from_mesh(o.data)
    dl = bm.verts.layers.deform.active
    kill = [v for v in bm.verts if pred(v.co, {names[i]: w for i, w in v[dl].items()} if dl else {})]
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
    bm.to_mesh(o.data)
    bm.free()
    return len(kill)


def near_neck(co, rj):
    return co.z > NECK_FROM and math.hypot(co.x - rj["neck"].x, co.y - rj["neck"].y) < NECK_R


def drop_islands(o):
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.faces.ensure_lookup_table()
    seen, kill = set(), []
    for f in bm.faces:
        if f.index in seen:
            continue
        stack, island = [f], []
        seen.add(f.index)
        while stack:
            g = stack.pop()
            island.append(g)
            for e in g.edges:
                for h in e.link_faces:
                    if h.index not in seen:
                        seen.add(h.index)
                        stack.append(h)
        if len(island) < MIN_ISLAND:
            kill += island
    bmesh.ops.delete(bm, geom=kill, context="FACES")
    bm.to_mesh(o.data)
    bm.free()
    return len(kill)


def cut_drawn_skin(o, skin):
    """Delete the shape's vertices above NECK_FROM that the drawing shows as skin (material_ids.py: hy_skin.npy, read
    at each corner's UV): the shape's own neck is thicker than Kofi's, and left in place it wraps his jaw in a sleeve."""
    T = skin.shape[0]
    bm = bmesh.new()
    bm.from_mesh(o.data)
    uvl = bm.loops.layers.uv.active
    if uvl is None:
        fail("the outfit has no UVs to read hy_skin.npy with")

    def on_skin(l):
        u, v = l[uvl].uv
        return skin[min(max(int((1.0 - v) * T), 0), T - 1), min(max(int(u * T), 0), T - 1)]
    kill = [v for v in bm.verts if v.co.z > NECK_FROM and any(on_skin(l) for l in v.link_loops)]
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
    bm.to_mesh(o.data)
    bm.free()
    return len(kill)


def cut_outfit(shape, rj, skin_objs, drawn_skin):
    cuts = {}
    for side in "LR":
        w, f = rj["hand" + side], rj["forearm" + side]
        d = (w - f).normalized()
        cuts["hand" + side] = delete_verts(
            shape, lambda co, wt, w=w, d=d, b="hand" + side: (co - w).dot(d) > WRIST_CUT and wt.get(b, 0.0) > 0.5)
    cuts["head"] = delete_verts(shape, lambda co, wt: co.z > HEAD_ABOVE or (
        co.z > COLLAR_TOP and math.hypot(co.x - rj["neck"].x, co.y - rj["neck"].y) < COLLAR_R))
    tree, bm = bvh_of(skin_objs)

    def on_skin(co, wt):
        if not near_neck(co, rj):
            return False
        hit = tree.find_nearest(co)
        return hit[0] is not None and (hit[3] < NECK_TOL or (co - hit[0]).dot(hit[1]) < 0.0)
    cuts["neck"] = delete_verts(shape, on_skin)
    bm.free()
    cuts["neck_drawn_skin"] = cut_drawn_skin(shape, drawn_skin)
    cuts["loose_faces"] = drop_islands(shape)
    return cuts


def keep_hands(body):
    """The outfit covers Kofi's arms and body and build_neck makes his neck: of kofi_body only the hands stay (a face
    stays when one of its vertices is mostly weighted to a hand)."""
    names = {g.index: g.name for g in body.vertex_groups}
    me = body.data
    hand = [bool(v.groups) and names[max(v.groups, key=lambda g: g.weight).group] in HAND_BONES for v in me.vertices]
    bm = bmesh.new()
    bm.from_mesh(me)
    gone = [f for f in bm.faces if not any(hand[v.index] for v in f.verts)]
    bmesh.ops.delete(bm, geom=gone, context="FACES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bm.to_mesh(me)
    bm.free()
    return len(gone)


def opening_loop(bm, rj):
    """The neck opening's edge, in order around it (the largest loop of open edges near the neck)."""
    def near(v):
        return v.co.z > NECK_FROM - OPENING_BELOW and math.hypot(v.co.x - rj["neck"].x, v.co.y - rj["neck"].y) < OPENING_R
    nb = {}
    for e in bm.edges:
        if e.is_boundary and near(e.verts[0]) and near(e.verts[1]):
            a, b = e.verts
            nb.setdefault(a, []).append(b)
            nb.setdefault(b, []).append(a)
    loops, seen = [], set()
    for v0 in sorted(nb, key=lambda v: v.index):
        if v0 in seen:
            continue
        loop, prev, v = [v0], None, v0
        seen.add(v0)
        while True:
            nxt = [w for w in nb[v] if w is not prev and w not in seen]
            if len(nb[v]) != 2 or not nxt:
                break
            prev, v = v, nxt[0]
            seen.add(v)
            loop.append(v)
        closed = len(loop) > 2 and loop[0] in nb[loop[-1]] and all(len(nb[w]) == 2 for w in loop)
        loops.append((closed, loop))
    if not loops:
        fail("the outfit has no open edge at the neck: the head and neck cuts left no opening")
    closed, loop = max(loops, key=lambda c: len(c[1]))
    if not closed:
        fail(f"the neck opening's edge is not one closed loop ({len(loop)} vertices in its longest run): check the cuts")
    return loop


def fit_opening(shape, rj):
    """Smooth the neck opening's edge (EDGE_RELAX: the cuts leave it jagged), then draw it in to COLLAR_FIT round the
    neck and raise it by COLLAR_LIFT, the outfit around it following and fading out over COLLAR_SPREAD of its surface
    (each vertex takes the move of the nearest edge vertex, by distance over the surface): the cuts took the collar that
    stood round his neck and left the opening lying out on his shoulders. Done once, before the levels of detail are
    made from the shape, so every level's collar has the same line."""
    bm = bmesh.new()
    bm.from_mesh(shape.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=WELD)
    bm.verts.index_update()
    loop = opening_loop(bm, rj)
    n = len(loop)
    for _ in range(EDGE_RELAX):
        p = [v.co.copy() for v in loop]
        for i, v in enumerate(loop):
            v.co = 0.5 * p[i] + 0.25 * (p[i - 1] + p[(i + 1) % n])
    c = rj["neck"]
    pull, lift = {}, {}
    for v in loop:
        r = math.hypot(v.co.x - c.x, v.co.y - c.y)
        pull[v] = max(0.0, r - COLLAR_FIT)
        lift[v] = COLLAR_LIFT * 0.5 * (1.0 + (v.co.y - c.y) / r)   # +Y is his back
    dist, src = {v: 0.0 for v in loop}, {v: v for v in loop}
    heap = [(0.0, v.index, v) for v in loop]
    heapq.heapify(heap)
    while heap:
        d, _, v = heapq.heappop(heap)
        if d > dist[v]:
            continue
        for e in v.link_edges:
            w = e.other_vert(v)
            nd = d + e.calc_length()
            if nd < COLLAR_SPREAD and nd < dist.get(w, math.inf):
                dist[w], src[w] = nd, src[v]
                heapq.heappush(heap, (nd, w.index, w))
    moves = []
    for v, d in dist.items():
        t = d / COLLAR_SPREAD
        k = 1.0 - t * t * (3.0 - 2.0 * t)
        h = Vector((v.co.x - c.x, v.co.y - c.y, 0.0))
        if h.length - pull[src[v]] * k < NECK_SIDE:
            fail(f"the collar would be drawn into his neck: an outfit vertex at {tuple(round(x, 3) for x in v.co)} "
                 f"would lie {h.length - pull[src[v]] * k:.3f} m from the neck's line (his neck: {NECK_SIDE})")
        moves.append((v, -h.normalized() * pull[src[v]] * k + Vector((0.0, 0.0, lift[src[v]] * k))))
    for v, m in moves:
        v.co += m
    bm.to_mesh(shape.data)
    bm.free()
    most = max(pull.values())
    return {"edge_vertices": n, "pulled_in_m": round(most, 3), "moved_vertices": len(moves),
            "most_stretch": round(1.5 * most / COLLAR_SPREAD, 3)}


def ordered_boundary(bm, verts):
    """The boundary vertices in verts, walked in order along their open edges (one closed loop, or fail)."""
    vs = set(verts)
    nb = {v: [e.other_vert(v) for e in v.link_edges if e.is_boundary and e.other_vert(v) in vs] for v in verts}
    if any(len(n) != 2 for n in nb.values()):
        return None
    loop, prev = [verts[0]], None
    while True:
        nxt = [w for w in nb[loop[-1]] if w is not prev]
        prev = loop[-1]
        if nxt[0] is loop[0]:
            return loop
        loop.append(nxt[0])
        if len(loop) > len(verts):
            return None


def head_rim(head):
    """kofi_head's open lower edge (under the jaw, behind the ears and at the nape): [(position, normal, weights)] in
    order around the neck. It is the head's lowest open loop (1.514 m under the chin at every level of detail; the
    mouth's and eyes' are higher). The head's UV seam at the back is open: a slit of coincident vertices runs up from
    the edge to the crown, and is passed over.
    Normals are the head's own (those the game shades with), so the neck can continue them exactly."""
    me, mw = head.data, head.matrix_world
    nmat = mw.to_3x3().inverted().transposed()
    bm = bmesh.new()
    bm.from_mesh(me)
    open_vs = {v for e in bm.edges if e.is_boundary for v in e.verts}
    comps, seen = [], set()
    for v0 in sorted(open_vs, key=lambda v: v.index):
        if v0 in seen:
            continue
        comp, stack = [], [v0]
        seen.add(v0)
        while stack:
            v = stack.pop()
            comp.append(v)
            for e in v.link_edges:
                w = e.other_vert(v)
                if e.is_boundary and w not in seen:
                    seen.add(w)
                    stack.append(w)
        comps.append(comp)
    if not comps:
        fail(f"{head.name} has no open edge for the neck to join")
    comp = min(comps, key=lambda cv: min((mw @ v.co).z for v in cv))
    loop = ordered_boundary(bm, sorted(comp, key=lambda v: v.index))
    if loop is None:
        fail(f"{head.name}: its lowest open edge is not one loop")
    low = min(range(len(loop)), key=lambda i: (mw @ loop[i].co).z)
    loop = loop[low:] + loop[:low]  # (from the edge's lowest point, under the chin: not on the slit)
    # pass over the slit: from a vertex, skip ahead to the last vertex later in the loop at the same place
    keep, i = [], 0
    while i < len(loop):
        keep.append(loop[i])
        p = loop[i].co
        later = [j for j in range(i + 1, len(loop)) if (loop[j].co - p).length < SEAM_GAP]
        i = (later[-1] if later else i) + 1
    if (keep[-1].co - keep[0].co).length < SEAM_GAP:
        keep.pop()
    names = {g.index: g.name for g in head.vertex_groups}
    normals = {}
    for li, lp in enumerate(me.loops):
        normals.setdefault(lp.vertex_index, Vector()).__iadd__(me.corner_normals[li].vector)
    rim = []
    for v in keep:
        mv = me.vertices[v.index]
        rim.append((mw @ v.co, (nmat @ normals[v.index]).normalized(), {names[g.group]: g.weight for g in mv.groups}))
    bm.free()
    return rim


def polar(p, c):
    return math.atan2(p.y - c.y, p.x - c.x), math.hypot(p.x - c.x, p.y - c.y)


def mix(wa, wb, t):
    return {k: (1.0 - t) * wa.get(k, 0.0) + t * wb.get(k, 0.0) for k in set(wa) | set(wb)}


def middle(pts):
    """The area centroid of the closed polyline pts, seen from above (z 0)."""
    A = cx = cy = 0.0
    for p, q in zip(pts, pts[1:] + pts[:1]):
        cr = p.x * q.y - q.x * p.y
        A, cx, cy = A + cr, cx + (p.x + q.x) * cr, cy + (p.y + q.y) * cr
    return Vector((cx / (3.0 * A), cy / (3.0 * A), 0.0))


def around(pts, c, what):
    """The closed polyline pts seen from c: (angle, radius) of each point and the turn from each to the next, in the
    order that turns anticlockwise. Fails unless it goes once round c without turning back."""
    pa = [polar(p, c) for p in pts]
    steps = [(pa[(i + 1) % len(pa)][0] - pa[i][0] + math.pi) % (2 * math.pi) - math.pi for i in range(len(pa))]
    if sum(steps) < 0.0:
        return None
    if min(steps) <= 0.0 or abs(sum(steps) - 2 * math.pi) > 1e-6:
        fail(f"{what} does not go once round its middle {tuple(round(x, 4) for x in c[:2])} without turning back "
             f"(it turns back by {math.degrees(-min(steps)):.1f} degrees): build_neck needs to see all of it from there")
    return pa, steps


def build_neck(body, head, cloth, rj, sub, rows):
    """Kofi's neck, one surface from the head's open lower edge (head_rim) down into the outfit's neck opening, added to
    kofi_body. Before it his neck was kofi_body's own (open at the sides: the old jacket's collar hid them), patched with
    rays, and a band of tee filled the gap to the collar: from behind and above the joins showed as steps, slits and
    holes and the band as a white ring (2026-12-02, in the game).

    Columns start at the head rim's vertices (sub more between two of them, on the rim's edge), so the neck meets the
    head with no crack. Each joins the rim to the opening at the same angle round each one's own middle (the chin
    overhangs the collar and the nape tucks in under the skull: the two middles are ~6 cm apart, and neither edge is
    seen whole from the other's) by a cubic curve: out of the rim straight on across the head's surface, into the
    opening at NECK_SLOPE below horizontal, handles NECK_HANDLE of the way between, ending NECK_TUCK inside the
    opening's edge and then going on down under it. Weights go over from the rim's to the edge's down each column, so
    the neck turns with the head at the top and with the outfit at the bottom. The rim row takes the head's normals. UVs
    lie in kofi_body_albedo's even skin (NECK_SKIN_UV). Returns a report."""
    rim = head_rim(head)
    ct = middle([p for p, _, _ in rim])
    turned = around([p for p, _, _ in rim], ct, f"{head.name}'s lower edge")
    if turned is None:
        rim = rim[::-1]
        turned = around([p for p, _, _ in rim], ct, f"{head.name}'s lower edge")
    bm_c = bmesh.new()
    bm_c.from_mesh(cloth.data)
    bm_c.transform(cloth.matrix_world)
    cnames = {g.index: g.name for g in cloth.vertex_groups}
    dl = bm_c.verts.layers.deform.active
    edge = [(v.co.copy(), {cnames[g]: w for g, w in v[dl].items()}) for v in opening_loop(bm_c, rj)]
    bm_c.free()
    cb = middle([p for p, _ in edge])
    turned = around([p for p, _ in edge], cb, f"{cloth.name}'s neck opening")
    if turned is None:
        edge = edge[::-1]
        turned = around([p for p, _ in edge], cb, f"{cloth.name}'s neck opening")
    ea, steps = turned

    def edge_at(a):
        """(radius, height, weights) of the opening at angle a round its middle."""
        for i, s in enumerate(steps):
            d = (a - ea[i][0]) % (2 * math.pi)
            if d <= s:
                t = d / s
                j = (i + 1) % len(edge)
                return ((1 - t) * ea[i][1] + t * ea[j][1], (1 - t) * edge[i][0].z + t * edge[j][0].z,
                        mix(edge[i][1], edge[j][1], t))
        fail(f"{cloth.name}: no neck opening at {math.degrees(a):.1f} degrees")

    cols = []
    for k in range(len(rim)):
        (p0, n0, w0), (p1, n1, w1) = rim[k], rim[(k + 1) % len(rim)]
        for s in range(sub + 1):
            f = s / (sub + 1)
            cols.append((p0.lerp(p1, f), n0.lerp(n1, f).normalized(), mix(w0, w1, f)))
    n = len(cols)
    slope = math.radians(NECK_SLOPE)
    tuck_in, tuck_down = NECK_TUCK
    down = Vector((0.0, 0.0, -1.0))
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.transform(body.matrix_world)
    dlb = bm.verts.layers.deform.verify()
    bgroups = {g.name: g.index for g in body.vertex_groups}
    grid, opening = [], []
    for j, (P0, n0, w0) in enumerate(cols):
        a = polar(P0, ct)[0]
        re, ze, we = edge_at(a)
        opening.append((a, re, ze))
        er = Vector((math.cos(a), math.sin(a), 0.0))
        P3 = Vector((cb.x, cb.y, ze)) + er * (re - tuck_in)
        k = NECK_HANDLE * (P3 - P0).length
        t0 = n0.cross(cols[(j + 1) % n][0] - cols[j - 1][0]).normalized()  # across the rim, in the head's surface
        if t0.dot(P3 - P0) < 0.0:
            t0 = -t0
        P1 = P0 + t0 * k
        P2 = P3 - (er * math.cos(slope) + down * math.sin(slope)) * k
        col = []
        for i in range(rows + 2):
            if i <= rows:
                t = i / rows
                p = (1 - t) ** 3 * P0 + 3 * (1 - t) ** 2 * t * P1 + 3 * (1 - t) * t * t * P2 + t ** 3 * P3
                wt = mix(w0, we, t * t * (3 - 2 * t))
            else:
                p, wt = P3 + down * tuck_down, we
            v = bm.verts.new(p)
            tot = sum(wt.values())
            if tot <= 0.0:
                fail(f"{body.name}: a neck vertex at {math.degrees(a):.0f} degrees has no weights")
            for name, w in wt.items():
                if w > 0.0:
                    if name not in bgroups:
                        bgroups[name] = body.vertex_groups.new(name=name).index
                    v[dlb][bgroups[name]] = w / tot
            col.append(v)
        grid.append(col)
    uvl = bm.loops.layers.uv.active
    if uvl is None:
        fail(f"{body.name} has no UVs for the neck")
    (u0, v0), (u1, v1) = NECK_SKIN_UV
    faces = []
    for j in range(n):
        for i in range(rows + 1):
            f = bm.faces.new((grid[j][i], grid[j][i + 1], grid[(j + 1) % n][i + 1], grid[(j + 1) % n][i]))
            f.smooth = True
            for lp, (jj, ii) in zip(f.loops, ((j, i), (j, i + 1), (j + 1, i + 1), (j + 1, i))):
                lp[uvl].uv = (u0 + (u1 - u0) * jj / n, v1 - (v1 - v0) * ii / (rows + 1))
            faces.append(f)
    bm.normal_update()
    # the columns run anticlockwise seen from above (to the right seen from outside): each face goes down, right, up
    if sum(f.normal.dot(f.calc_center_median() - Vector((cb.x, cb.y, f.calc_center_median().z))) for f in faces) < 0.0:
        fail(f"{body.name}: the neck's faces came out facing in")
    bm.transform(body.matrix_world.inverted())
    bm.verts.index_update()
    to_local = body.matrix_world.to_3x3().transposed()
    tops = {grid[j][0].index: (to_local @ n0).normalized() for j, (_, n0, _) in enumerate(cols)}
    bm.to_mesh(body.data)
    bm.free()
    me = body.data
    me.normals_split_custom_set([tops.get(lp.vertex_index, me.corner_normals[li].vector)
                                 for li, lp in enumerate(me.loops)])
    return {"columns": n, "rows": rows + 2, "faces": len(faces), "head_rim_vertices": len(rim),
            "middles": [[round(x, 4) for x in c[:2]] for c in (ct, cb)],
            "opening_r_z": {round(math.degrees(a)): [round(r, 3), round(z, 3)] for a, r, z in opening[::max(1, n // 8)]}}


def tri_count(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)


def decimated_copy(o, tris, name):
    c = o.copy()
    c.data = o.data.copy()
    c.name = name
    c.data.name = name
    bpy.context.scene.collection.objects.link(c)
    m = c.modifiers.new("dec", "DECIMATE")
    m.ratio = min(1.0, tris / tri_count(o))
    m.use_collapse_triangulate = True
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = c
    c.select_set(True)
    bpy.ops.object.modifier_apply(modifier="dec")
    return c


def bind(o, rig, mat):
    o.parent = rig
    o.matrix_parent_inverse = Matrix.Identity(4)
    m = o.modifiers.new("Armature", "ARMATURE")
    m.object = rig
    o.data.materials.clear()
    o.data.materials.append(mat)


# ---- review image -------------------------------------------------------------------------------------------------
def joints_image(V, J, path, size=900):
    """Front and side silhouettes of the scaled shape with the joints found, for review."""
    img = np.zeros((size, size * 2, 4), np.float32)
    img[..., 3] = 1.0
    sc = size / 1.9

    def px(x, z, ox):
        return int(ox + size / 2 + x * sc), int(z * sc + 0.05 * sc)
    for ox, axis in ((0, 0), (size, 1)):
        for p in V[::3]:
            u, v = px(p[axis] if axis == 0 else -p[1], p[2], ox)
            if 0 <= u < size * 2 and 0 <= v < size:
                img[v, u, :3] = 0.45
        for b, q in J.items():
            u, v = px(q[axis] if axis == 0 else -q[1], q[2], ox)
            img[max(0, v - 4):v + 5, max(0, u - 4):u + 5, :3] = (1.0, 0.25, 0.1)
    im = bpy.data.images.new("joints", size * 2, size, alpha=True)
    im.pixels = img.ravel()
    im.filepath_raw = str(path)
    im.file_format = "PNG"
    im.save()


def hero_info(base_info_path, glb):
    """hero.json for the fitted kofi.glb: kofi_base's (the game reads its textures, eyes and always_jacket), with the
    new model's triangles per part and level of detail and its size, without the old jacket's maps or the export's run
    time, and with always_jacket on: the outfit has the jacket on, and there is no separate jacket to take off."""
    man = json.loads(base_info_path.read_text())
    if list(man) != ["kofi"]:
        fail(f"{base_info_path}: expected one hero, kofi; found {list(man)}")
    info = man["kofi"]
    lods = []
    for i, parts in enumerate(info["lod"]):
        sfx = "" if i == 0 else f"_{i}"
        lod = {}
        for part in parts:
            if part in ("total", "jacket"):
                continue
            o = bpy.data.objects.get(f"kofi_{part}{sfx}")
            if o is None:
                fail(f"kofi_{part}{sfx}, listed in {base_info_path.name}, is not in the fitted model")
            lod[part] = tri_count(o)
        lod["total"] = sum(lod.values())
        lods.append(lod)
    info["lod"] = lods
    info["bytes"] = glb.stat().st_size
    info["tex"] = {k: v for k, v in info["tex"].items() if not k.startswith("jacket_")}
    info.pop("seconds", None)
    info["always_jacket"] = True
    return man


def main(base_path, base_info_path, shape_path, skin_path, out_dir):
    out_dir.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rig, base, rj = load_base(base_path)
    top = max(verts_world(base[n])[:, 2].max() for n in ("kofi_head", "kofi_fur"))
    shape, scale = load_shape(shape_path, top)
    V = verts_world(shape)
    BV = np.vstack([verts_world(base[n]) for n in ("kofi_body", "kofi_cloth", "kofi_head")])
    BV = BV[np.linalg.norm(BV, axis=1) < 5.0]  # kofi_cloth carries padding vertices at about 1e7 m
    JV = verts_world(base["kofi_jacket"])
    J, report = find_joints(V, BV, JV[np.linalg.norm(JV, axis=1) < 5.0], rj, hand_length(base["kofi_body"], rj))
    joints_image(V, J, out_dir / "fit_joints.png")
    report["shape_scale"] = round(scale, 4)
    report["top_of_head"] = round(float(top), 3)
    report["joint_moves_m"] = {b: round((J[b] - rj[b]).length, 3) for b in MAIN_BONES}

    skel = build_skeleton(J, rig)
    report["unweighted_vertices"] = skin(shape, skel)
    pose_to_rig(shape, skel, J, rj)
    report["build"] = reshape(shape)

    report["cut_vertices"] = cut_outfit(shape, rj, [base["kofi_body"], base["kofi_head"]], np.load(skin_path))
    report["opening"] = fit_opening(shape, rj)
    cloth_mat = base["kofi_cloth"].data.materials[0]
    for n in [k for k in base if k.startswith(("kofi_cloth", "kofi_jacket"))]:
        me = base[n].data
        bpy.data.objects.remove(base.pop(n))
        bpy.data.meshes.remove(me)  # (frees the name kofi_cloth for the new outfit)
    lods = [decimated_copy(shape, t, "kofi_cloth" + ("" if i == 0 else f"_{i}")) for i, t in enumerate(LOD_TRIS)]
    bpy.data.objects.remove(shape)
    report["cloth_triangles"] = [tri_count(o) for o in lods]
    report["body_faces_dropped"] = {}
    for i, o in enumerate(lods):
        bind(o, rig, cloth_mat)
        sfx = "" if i == 0 else f"_{i}"
        body = base["kofi_body" + sfx]
        report["body_faces_dropped"][body.name] = keep_hands(body)
        report.setdefault("neck", {})[body.name] = build_neck(body, base["kofi_head" + sfx], o, rj, *NECK_GRID[i])
    report["body_triangles"] = [tri_count(base[n]) for n in ("kofi_body", "kofi_body_1", "kofi_body_2")]

    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.export_scene.gltf(filepath=str(out_dir / "kofi.glb"), export_format="GLB", export_skins=True,
                              export_morph=True, export_animations=False, export_image_format="NONE", export_yup=True,
                              # the hair's colours as COLOR_0, as in kofi_base (the default adds a white set first)
                              export_vertex_color="ACTIVE", export_all_vertex_colors=False)
    (out_dir / "hero.json").write_text(json.dumps(hero_info(base_info_path, out_dir / "kofi.glb"), indent=1) + "\n")
    (out_dir / "fit_report.json").write_text(json.dumps(report, indent=1, sort_keys=True) + "\n")
    print("fit_rig:", json.dumps(report, sort_keys=True))


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(argv) != 5:
        sys.exit(__doc__)
    main(*(Path(a) for a in argv))
