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
2. Find its joints. The shape stands in a loose A pose. Each forearm's line runs through the middles of the
   sleeve's own closed loop in horizontal sections (loops of the mesh's cut, so a sleeve that touches the body is
   still told apart), from just above the cuff to where the sleeve joins the body; the legs' lines through the middles
   of horizontal slices. Joints are placed on those lines at the rig's own bone lengths (the lengths in kofi_base),
   measured from the fingertips (arms) and the ankle height (legs). The shoulder joints and the base of the neck are
   measured against kofi_base's jacket (shoulder_joint, neck_base_dz); the spine is the rig's, stretched to the shape's
   hips and the base of its neck. The two arms' joints must mirror each other (ARM_MIRROR_TOL); each side keeps its
   own, so posing takes each sleeve to the rig round its own bones.
3. Skin the shape to a skeleton at those joints (Blender's automatic weights), then pose that skeleton so every bone
   lies on the rig's rest bone (each bone moved to the rig joint and turned and stretched to the next one) and apply
   the pose. The shape is then in the rig's rest pose and carries weights named after the rig's bones.
3b. Reshape it to the lead's build (SHOULDERS, HIPS): spread the shoulders sideways and draw the hips in.
3c. Set the arms' share of the weights again from the top of the shoulder to the wrist (arm_weights): a share along
   the arm (the top of the shoulder stays with the clavicle, the upper arm's share rises over the deltoid) times a
   share across from the body to the sleeve by distance over the surface; at most 4 bones per vertex.
4. Cut the shape's own hands, head and neck away (Kofi's hands and head stay; the neck wherever the drawing shows
   skin above NECK_FROM), smooth the neck opening's edge and draw the collar in round his neck (fit_opening), and make
   the two lower levels of detail. Of kofi_body only
   the hands stay (the outfit covers the rest); his neck is made new for each level, one surface from the head's lower
   edge down into the outfit's neck opening (build_neck).
5. Write kofi.glb: the rig, kofi_head, kofi_hair, kofi_eyes, kofi_fur unchanged; kofi_body cut; kofi_cloth the new
   outfit. The old kofi_cloth and kofi_jacket are left out (the new outfit has the jacket on). Write hero.json.
   Before writing, every level of the outfit is measured against the rig (fit_checks: the sleeves mirror each other,
   every arm bone lies in its sleeve's middle, the top of the shoulder and the body beside the arm are not bound to
   the arm); the stage fails if one is not met.

Deterministic: no random choices; Blender's automatic weights and decimation are deterministic for the same input.
Fails loudly when a limb cannot be found, when vertices are left without weights or when a fit check is not met.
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
ARM_OUT = 0.22        # |x| beyond which the shape's lowest point on a side is a fingertip (the hips are 0.20 wide each
                      # side; the boots, which reach 0.25, are below LEG_FIT[1])
LEG_FIT = (0.15, 0.60)  # heights where the legs are separate and straight (above the boots, below the crotch)
SLICE_STEP = 0.01     # m between the horizontal sections the arm's middle line is measured on
ARM_FIT_ABOVE_WRIST = 0.04  # the forearm line is fitted from this far above the wrist (the cuff flares out round the
                      # wrist: the sections' middles stand still from the wrist to 4 cm above it, measured 2026-12-13) to
                      # the highest section where the sleeve is still its own closed loop, just under the elbow
ARM_MIRROR_TOL = 0.03  # m: the shape is symmetric (90 % of its vertices lie within 1.2 cm of the mirror image of
                      # another, the mesh's own spacing; the sleeves' sections at one height are up to 1.5 cm apart from
                      # side to side, measured 2026-12-13, and the wrist is extrapolated below them), so the joints found
                      # on its two sides must be mirror images within this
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
EDGE_FOLD = 3.0       # degrees: the lower levels of detail's decimation can leave the opening's edge folding back on
                      # itself round its middle by a degree or two where two of its vertices line up with the middle
                      # (0.0 and 1.3 degrees, measured 2026-12-13); build_neck passes over such vertices, and fails on more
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
SHOULDERS = 0.585     # m across the dropped sleeves
HIPS = 0.382          # m across the untucked hem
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
# Shoulder skinning (step 3c, arm_weights). Blender's automatic weights, taken in the shape's A pose where the upper arm
# is joined to the body down to the elbow, bound the top of the shoulder 57 % to the upper arm and the chest 15-30 % to
# it as far in as 5 cm from the middle (measured 2026-12-13): a raised arm lifted the shoulder into a hump above the
# neck and pulled the chest out; and the body kept 10-40 % on the arm down to below the elbow. From the shoulder to the
# wrist the arm's share is set again, in the rig's rest pose, as the product of a share along the arm and a share
# across from the body to the arm.
SHOULDER_RAMP = (-0.10, 0.16)  # DESIGN: m along the upper arm from the shoulder joint (down the arm positive) over which
                      # the arm's share rises from 0 to 1 (smoothstep). The top of the shoulder (the outfit's surface is
                      # 6-7 cm above the joint, measured 2026-12-13) keeps under a tenth on the arm and stays with the
                      # clavicle, as a garment's yoke does; the share is full a little past the middle of the upper arm,
                      # where the deltoid ends (it inserts near the middle of the upper arm bone). Starting the rise at
                      # the top of the shoulder, (-0.06, 0.12), stretched the shoulder's surface 1.6 times (95th
                      # percentile of its edges) with the arms overhead (jump_stand), against 1.3 with the automatic
                      # weights; this ramp: 1.3 (measured 2026-12-13)
ARM_CORE_U = 0.02     # DESIGN, m: vertices less than this inside the bones' line (seen from the front, between the
                      # shoulder and the wrist) are the arm's, ...
BODY_CORE_U = 0.12    # DESIGN, m: ... and vertices more than this inside it the body's. Between the two the arm's
                      # share is the geodesic distance (over the surface) to the body's part over the sum of the
                      # distances to both. The sleeve reaches 6.5 cm in from the bone and meets the body there along a
                      # crease (the shape's arm is joined to its body down to the elbow, measured 2026-12-13), so the
                      # share must change across that join, and the join stretches when the arm rises. Narrower (0.035,
                      # 0.085) kept the body beside the arm stiller but stretched the join more than the automatic
                      # weights did, arms overhead (jump_stand: 95th percentile edge stretch 3.8 against 3.3) and opened
                      # it into pale gaps under the arms; with these it is 2.9, and the chest within 12 cm of the bone
                      # line, which the automatic weights had 15-40 % on the arm, carries none (measured 2026-12-13)
MAX_INFLUENCES = 4    # bones per vertex, as the game's glTF skin carries (JOINTS_0 / WEIGHTS_0)
# What the fit must deliver (fit_checks, on every level of detail; the stage fails otherwise):
CHECK_MIRROR = 0.006  # m: the left and right upper sleeves' outer reach agree within this at each height
CHECK_MIRROR_FOREARM = 0.015  # m: the forearm sleeves' widths agree within this: the shape's own left forearm is 5-8 mm
                      # wider than its right (its sections in the A pose, measured 2026-12-13), and the lowest level of
                      # detail adds up to 4 mm
CHECK_CENTRE = 0.012  # m: each arm bone lies within this of its sleeve's middle (x and front to back) in every section
                      # (the aim is 1 cm: kofi_cloth's sections are within 0.9 cm, single sections of the lower levels of
                      # detail scatter by a few mm more, measured 2026-12-13)
CHECK_CAP_ARM = 0.15  # the top of the shoulder (more than 3 cm above the shoulder joint) carries at most this share on
                      # the upper arm, on average ...
CHECK_SIDE_ARM = 0.10  # ... and the body's side under the arm (more than BODY_CORE_U inside the bone's line) at most this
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


def triangles(o):
    o.data.calc_loop_triangles()
    T = np.empty(len(o.data.loop_triangles) * 3, np.int64)
    o.data.loop_triangles.foreach_get("vertices", T)
    return T.reshape(-1, 3)


def sections(V, T, z):
    """The closed loops in which the plane at height z cuts the triangle mesh (V, T), as arrays of points (where the
    mesh's edges cross the plane). Two crossings are in one loop when they are on one triangle; so a sleeve that only
    touches the body is still its own loop, which a gap between points cannot tell."""
    E = np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), axis=1)
    tri = np.tile(np.arange(len(T)), 3)
    a, b = V[E[:, 0], 2] - z, V[E[:, 1], 2] - z
    x = (a < 0.0) != (b < 0.0)
    keys, idx = np.unique(E[x, 0] * len(V) + E[x, 1], return_inverse=True)
    t = a[x] / (a[x] - b[x])
    pts = np.empty((len(keys), 3))
    pts[idx] = V[E[x, 0]] + (V[E[x, 1]] - V[E[x, 0]]) * t[:, None]
    parent = list(range(len(keys)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    order = np.argsort(tri[x], kind="stable")
    for i, j in zip(order[:-1], order[1:]):
        if tri[x][i] == tri[x][j]:
            ri, rj_ = root(idx[i]), root(idx[j])
            parent[max(ri, rj_)] = min(ri, rj_)
    roots = np.array([root(i) for i in range(len(keys))])
    return [pts[roots == r] for r in np.unique(roots)]


def arm_section(V, T, z, sgn):
    """The sleeve's own loop at height z on the side sgn (the outermost loop, when it lies wholly on that side), or
    None where the sleeve has joined the body."""
    loops = sections(V, T, z)
    if len(loops) < 2:
        return None
    outer = max(loops, key=lambda p: sgn * p[:, 0].mean())
    return outer if (sgn * outer[:, 0]).min() > 0.0 else None


def middle_of(p):
    """The middle of a section, x and y: the centre of its bounding box (a vertex mean leans to the denser side)."""
    return 0.5 * (p[:, :2].min(0) + p[:, :2].max(0))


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


def find_joints(V, T, BV, JV, rj, hand_len):
    J = {}
    bl = {b: (rj[TAIL_OF[b]] - rj[b]).length for b in TAIL_OF}
    report = {}
    for side, sgn in (("L", 1.0), ("R", -1.0)):
        # arm: the sleeve's own loop in each section, from the wrist up to where the sleeve joins the body
        out = V[(sgn * V[:, 0] > ARM_OUT) & (V[:, 2] > LEG_FIT[1])]
        if len(out) == 0:
            fail(f"arm {side}: nothing of the shape beyond |x| {ARM_OUT}; is the shape in an A pose?")
        tip = float(out[:, 2].min())
        wrist_z = tip + hand_len
        rows = []
        for z in np.arange(wrist_z + ARM_FIT_ABOVE_WRIST, rj["upperarm" + side].z, SLICE_STEP):
            p = arm_section(V, T, z, sgn)
            if p is None:
                break
            rows.append((z, middle_of(p)))
        if len(rows) < 10:
            fail(f"arm {side}: the sleeve is its own loop in only {len(rows)} sections above the wrist (at least 10 "
                 f"are needed for its line); is the shape in an A pose?")
        pit = rows[-1][0]
        p0, d = fit_line([r[0] for r in rows], np.array([r[1] for r in rows]))  # the forearm: the elbow is bent
        wrist = point_at_z(p0, d, wrist_z)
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
        off = max((Vector((m[0], m[1], z)) - point_at_z(p0, d, z)).length for z, m in rows)
        report["arm" + side] = {"fingertips_z": round(tip, 3), "sleeve_own_loop_to_z": round(float(pit), 3),
                                "sections_fitted": len(rows), "forearm_from_vertical_deg": round(math.degrees(math.acos(d.z)), 1),
                                "sections_off_line_m": round(off, 4)}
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
    report["arm_mirror_m"] = {}
    for b in ("upperarm", "forearm", "hand"):
        # the shape is near symmetric, so the two sides' joints must nearly mirror each other. Each side keeps its own:
        # each is found on its own sleeve, and posing takes each sleeve to the rig's symmetric joints round its own
        # (the shape's left shoulder stands 1-1.5 cm wider than its right, measured 2026-12-13)
        lft, rgt = J[b + "L"], J[b + "R"]
        mirrored = Vector((-rgt.x, rgt.y, rgt.z))
        gap = (lft - mirrored).length
        report["arm_mirror_m"][b] = round(gap, 4)
        if gap > ARM_MIRROR_TOL:
            fail(f"{b}: the joints found on the left {tuple(round(c, 3) for c in lft)} and the right "
                 f"{tuple(round(c, 3) for c in rgt)} are {gap:.3f} m from mirror images (at most {ARM_MIRROR_TOL}): "
                 f"the shape's arms differ, or the sections missed a sleeve; see fit_joints.png")
    for side in "LR":
        a = report["arm" + side]
        a["upperarm_len"] = round((J["forearm" + side] - J["upperarm" + side]).length, 3)
        a["forearm_len"] = round((J["hand" + side] - J["forearm" + side]).length, 3)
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
    # Draped cotton sits away from the belt. Taper the lower sleeves below
    # the short sleeve opening while preserving the fitted wrist openings.
    waist = band(z, (0.79, 0.86, 1.04, 1.27)) * (1.0 - arm)
    P[:, 1] *= 1 + 0.065 * waist
    sleeve = band(z, (0.89, 0.96, 1.10, 1.15)) * arm
    P[:, 0] -= (P[:, 0] - np.sign(x) * 0.234) * 0.16 * sleeve
    P[:, 1] *= 1 - 0.1 * sleeve
    o.data.vertices.foreach_set("co", P.ravel())
    o.data.update()
    return {"shoulders_m": [round(before[0], 3), round(width(P[:, 0], in_sh), 3)],
            "hips_m": [round(before[1], 3), round(width(P[:, 0], in_hip), 3)],
            "shoulder_spread": round(k, 4), "hip_narrowing": round(h, 4)}


# ---- 3c. shoulder skinning ----------------------------------------------------------------------------------------
def smoothstep(x, a, b):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def read_weights(o):
    """(names, W): W[vertex, group] for the groups of o."""
    names = [g.name for g in o.vertex_groups]
    W = np.zeros((len(o.data.vertices), len(names)))
    for v in o.data.vertices:
        for g in v.groups:
            W[v.index, g.group] = g.weight
    return names, W


def write_weights(o, W):
    for gi, g in enumerate(o.vertex_groups):
        col = W[:, gi]
        g.remove([int(i) for i in np.flatnonzero(col <= 0.0)])
        for i in np.flatnonzero(col > 0.0):
            g.add([int(i)], float(col[i]), "REPLACE")


def mesh_points(o):
    co = np.empty(len(o.data.vertices) * 3)
    o.data.vertices.foreach_get("co", co)
    return co.reshape(-1, 3)


def arm_axes(P, rj, side, sgn):
    """Along and across the upper arm of side, for points P (rig frame): t, the distance down the arm from the
    shoulder joint, and u, the distance out from the bone's line towards the outside (negative inside, towards the
    body), in the plane through the bone facing the front."""
    s, e = np.array(rj["upperarm" + side]), np.array(rj["forearm" + side])
    length = float(np.linalg.norm(e - s))
    a = (e - s) / length
    out = np.array([sgn, 0.0, 0.0]) - a * a[0] * sgn
    out /= np.linalg.norm(out)
    t = (P - s) @ a
    return t, (P - s - t[:, None] * a) @ out, length


def geodesic(nbrs, seeds):
    """Distance over the surface (along edges, Dijkstra) from the seed vertices to every vertex (inf: not reached)."""
    dist = np.full(len(nbrs), np.inf)
    heap = [(0.0, int(i)) for i in np.flatnonzero(seeds)]
    for _, i in heap:
        dist[i] = 0.0
    heapq.heapify(heap)
    while heap:
        d, v = heapq.heappop(heap)
        if d > dist[v]:
            continue
        for w, ln in nbrs[v]:
            if d + ln < dist[w]:
                dist[w] = d + ln
                heapq.heappush(heap, (d + ln, w))
    return dist


def arm_line(P, rj, side, sgn):
    """Along and across the whole arm of side (upper arm and forearm), for points P (rig frame), from the nearer of the
    two bones: s, the distance down the arm from the shoulder joint (negative above it), u as in arm_axes. Also the
    distance from the shoulder to the wrist along the bones."""
    t1, u1, l1 = arm_axes(P, rj, side, sgn)
    e, w = np.array(rj["forearm" + side]), np.array(rj["hand" + side])
    l2 = float(np.linalg.norm(w - e))
    a = (w - e) / l2
    out = np.array([sgn, 0.0, 0.0]) - a * a[0] * sgn
    out /= np.linalg.norm(out)
    t2 = (P - e) @ a
    u2 = (P - e - t2[:, None] * a) @ out
    d1 = np.linalg.norm(P - (np.array(rj["upperarm" + side]) + np.clip(t1, 0.0, l1)[:, None] * (e - rj["upperarm" + side]) / l1), axis=1)
    d2 = np.linalg.norm(P - (e + np.clip(t2, 0.0, l2)[:, None] * a), axis=1)
    fore = (d2 < d1) & (t2 > 0.0)
    return np.where(fore, l1 + t2, t1), np.where(fore, u2, u1), l1 + l2


def arm_weights(o, rj):
    """Set each arm's share of the outfit's weights from the top of the shoulder to the wrist (SHOULDER_RAMP,
    ARM_CORE_U, BODY_CORE_U), in the rig's rest pose. The arm's own bones keep their split of its share (the upper arm
    and the forearm at the elbow); the other bones (clavicle, spine) keep theirs of the rest, which goes to the clavicle
    where the automatic weights gave them nothing. Past the wrist (the cuff, cut at the hand) the automatic weights
    stay. Then at most MAX_INFLUENCES per vertex, normalised."""
    if o.matrix_world != Matrix.Identity(4):
        fail("the outfit must be in the rig's frame before its shoulders are skinned")
    P = mesh_points(o)
    names, W = read_weights(o)
    if (W.sum(1) <= 0.0).any():
        fail(f"{int((W.sum(1) <= 0.0).sum())} outfit vertices have no weights to share out at the shoulders")
    nbrs = [[] for _ in range(len(P))]
    for e in o.data.edges:
        a, b = e.vertices
        ln = float(np.linalg.norm(P[a] - P[b]))
        nbrs[a].append((b, ln))
        nbrs[b].append((a, ln))
    col = {n: i for i, n in enumerate(names)}
    # The model has a continuous surface from sleeve to ribs. Anchor the
    # broad panels to the torso, tapering at the waist and leaving the
    # inside of the cuff free. Blender coordinates are Z up, in metres.
    x, depth, z = np.abs(P[:, 0]), np.abs(P[:, 1]), P[:, 2]
    half_width = 0.133 + 0.019 * smoothstep(z, 1.10, 1.35)
    panel = (x < half_width) & (depth > 0.066) & (z > 1.07) & (z < 1.48)
    report = {}
    for side, sgn in (("L", 1.0), ("R", -1.0)):
        for b in ("upperarm" + side, "clav" + side):
            if b not in col:
                fail(f"the outfit has no vertex group {b} after skinning")
        arm = np.array([n in ("upperarm" + side, "forearm" + side, "hand" + side) for n in names])
        s, u, length = arm_line(P, rj, side, sgn)
        d_arm = geodesic(nbrs, (u >= -ARM_CORE_U) & (s >= 0.0) & (s <= length))
        d_body = geodesic(nbrs, (u <= -BODY_CORE_U) | panel)
        # loose pieces of the shape (drop_islands removes the small ones after the cuts) that reach neither part keep
        # their automatic weights; one that reaches only one part goes with it
        apart = np.isinf(d_arm) & np.isinf(d_body)
        across = np.where(np.isinf(d_arm), 0.0, np.where(np.isinf(d_body), 1.0,
                          d_body / np.maximum(d_body + d_arm, 1e-9)))
        keep = apart | (s > length)
        tot = W.sum(1)
        old_arm, old_rest = W[:, arm].sum(1), W[:, ~arm].sum(1)
        new = np.where(keep, old_arm / tot, smoothstep(s, *SHOULDER_RAMP) * across)
        k_arm = np.divide(new * tot, old_arm, out=np.zeros_like(new), where=old_arm > 0.0)
        k_rest = np.divide((1.0 - new) * tot, old_rest, out=np.zeros_like(new), where=old_rest > 0.0)
        W[:, arm] *= k_arm[:, None]
        W[:, ~arm] *= k_rest[:, None]
        W[old_arm <= 0.0, col["upperarm" + side]] += (new * tot)[old_arm <= 0.0]
        W[old_rest <= 0.0, col["clav" + side]] += ((1.0 - new) * tot)[old_rest <= 0.0]
        report[side] = {"vertices_changed": int((np.abs(new - old_arm / tot) > 0.01).sum()),
                        "loose_vertices_kept": int(apart.sum())}
    # Let the shirt bridge both legs at the hem. Leave part of each thigh's
    # motion in the fabric for high steps. Anchor the back over the ribs so
    # sleeve rotation cannot drag the shirt through the chest.
    free = 1.0 - np.clip(W[:, [n in ARM_BONES for n in names]].sum(axis=1), 0, 1)
    drape = 0.73 * band(z, (0.70, 0.84, 0.95, 1.11)) * free
    W *= 1 - drape[:, None]
    W[:, col["hips"]] += drape
    ribs = 0.64 * band(z, (1.02, 1.18, 1.29, 1.45)) * free
    W *= 1 - ribs[:, None]
    W[:, col["spine2"]] += ribs
    W /= W.sum(1, keepdims=True)
    order = np.argsort(-W, axis=1, kind="stable")
    W[np.arange(len(W))[:, None], order[:, MAX_INFLUENCES:]] = 0.0
    W /= W.sum(1, keepdims=True)
    write_weights(o, W)
    return report


# ---- checks -------------------------------------------------------------------------------------------------------
CHECK_STEP = 0.02     # m between the sections the checks measure
SIDE_STRIP = 0.035    # m: the strip of body checked next to the sleeve, from BODY_CORE_U inwards
CAP_ABOVE = 0.03      # m above the shoulder joint, along the arm, from which the shoulder's top is checked ...
CAP_ACROSS = 0.075    # ... within this of the bone's line, seen from the front (the sleeve's half width at the joint)


def bone_at(rj, side, z):
    """The point of the arm bones of side at height z (the upper arm above the elbow, the forearm below)."""
    for a, b in (("upperarm", "forearm"), ("forearm", "hand")):
        p, q = rj[a + side], rj[b + side]
        if q.z <= z <= p.z:
            return p.lerp(q, (z - p.z) / (q.z - p.z))
    fail(f"no arm bone of side {side} at height {z:.3f}")


def fit_checks(o, rj):
    """Measure the fitted outfit o (rest pose, rig frame) against the rig and fail unless: the sleeves mirror each
    other (CHECK_MIRROR: outer reach on the upper arm, width on the forearm), every arm bone lies in its sleeve's middle
    (CHECK_CENTRE: x and front to back on the forearm, where the sleeve is its own loop; front to back on the upper arm,
    where it is joined to the body, from the half of the section outside the bone), and the shoulder's top and the body
    beside the arm are not bound to the arm (CHECK_CAP_ARM, CHECK_SIDE_ARM). Returns the measurements."""
    P, T = mesh_points(o), triangles(o)
    names, W = read_weights(o)
    W = W / W.sum(1, keepdims=True)
    bad, rep = [], {}
    fore = np.arange(rj["handL"].z + 0.08, rj["forearmL"].z, CHECK_STEP)  # the cuff ends 1.5 cm past the wrist
    # the upper sleeve, below the deltoid (above it the outfit is the shoulder, SHOULDER_RAMP)
    upper = np.arange(rj["forearmL"].z + CHECK_STEP, rj["upperarmL"].z - SHOULDER_RAMP[1], CHECK_STEP)
    m = {}
    for side, sgn in (("L", 1.0), ("R", -1.0)):
        off, width, reach = [], [], []
        for z in fore:
            p = arm_section(P, T, z, sgn)
            if p is None:
                continue
            c, b = middle_of(p), bone_at(rj, side, z)
            off.append(max(abs(b.x - c[0]), abs(b.y - c[1])))
            width.append((z, float(np.ptp(p[:, 0]))))
        for z in upper:
            b = bone_at(rj, side, z)
            S = np.vstack(sections(P, T, z))
            S = S[sgn * S[:, 0] > 0.0]
            reach.append((z, float((sgn * S[:, 0]).max())))
            half = S[sgn * (S[:, 0] - b.x) > 0.0]
            off.append(abs(b.y - 0.5 * (half[:, 1].min() + half[:, 1].max())))
        if len(width) < 3:
            bad.append(f"arm {side}: the forearm's sleeve is its own loop in only {len(width)} sections")
        t, u, length = arm_axes(P, rj, side, sgn)
        share = W[:, [n in ("upperarm" + side, "forearm" + side, "hand" + side) for n in names]].sum(1)
        cap = (t < -CAP_ABOVE) & (np.abs(u) < CAP_ACROSS)
        strip = (u <= -BODY_CORE_U) & (u > -BODY_CORE_U - SIDE_STRIP) & (t > 0.0) & (t < length)
        m[side] = {"width": dict(width), "reach": dict(reach)}
        rep[side] = {"bone_off_middle_max_m": round(max(off), 4), "cap_arm_share": round(float(share[cap].mean()), 3),
                     "side_arm_share": round(float(share[strip].mean()), 3)}
        if max(off) > CHECK_CENTRE:
            bad.append(f"arm {side}: a bone lies {max(off):.3f} m from its sleeve's middle (at most {CHECK_CENTRE})")
        if share[cap].mean() > CHECK_CAP_ARM:
            bad.append(f"arm {side}: the shoulder's top is {share[cap].mean():.2f} on the arm (at most {CHECK_CAP_ARM})")
        if share[strip].mean() > CHECK_SIDE_ARM:
            bad.append(f"arm {side}: the body beside the arm is {share[strip].mean():.2f} on the arm (at most {CHECK_SIDE_ARM})")
    for what, tol in (("width", CHECK_MIRROR_FOREARM), ("reach", CHECK_MIRROR)):
        both = [z for z in m["L"][what] if z in m["R"][what]]
        gap = max(abs(m["L"][what][z] - m["R"][what][z]) for z in both) if both else math.inf
        rep[f"{what}_left_right_max_m"] = round(gap, 4)
        if gap > tol:
            bad.append(f"the sleeves' {what} differs by {gap:.4f} m between left and right (at most {tol})")
    if bad:
        fail(f"{o.name}: " + "; ".join(bad))
    return rep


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


def unfold(edge, c, what):
    """The opening's edge [(position, weights)] without the vertices where it folds back round its middle c by at most
    EDGE_FOLD (seen from c, a vertex that is not past the last one kept, going round the way the edge mostly turns).
    Fails on a larger fold. Returns the edge and the number of vertices passed over."""
    ang = [polar(p, c)[0] for p, _ in edge]
    turn = sum((ang[(i + 1) % len(ang)] - ang[i] + math.pi) % (2 * math.pi) - math.pi for i in range(len(ang)))
    sgn = 1.0 if turn > 0.0 else -1.0
    keep = [0]
    for i in range(1, len(edge)):
        step = sgn * ((ang[i] - ang[keep[-1]] + math.pi) % (2 * math.pi) - math.pi)
        if step > 0.0:
            keep.append(i)
        elif step < -math.radians(EDGE_FOLD):
            fail(f"{what} folds back by {math.degrees(-step):.1f} degrees round its middle (at most {EDGE_FOLD}) at "
                 f"{tuple(round(x, 3) for x in edge[i][0])}: build_neck needs to see all of it from there")
    return [edge[i] for i in keep], len(edge) - len(keep)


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
    edge, folds = unfold(edge, cb, f"{cloth.name}'s neck opening")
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
    return {"columns": n, "rows": rows + 2, "faces": len(faces), "head_rim_vertices": len(rim), "edge_folds_passed": folds,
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
    J, report = find_joints(V, triangles(shape), BV, JV[np.linalg.norm(JV, axis=1) < 5.0], rj, hand_length(base["kofi_body"], rj))
    joints_image(V, J, out_dir / "fit_joints.png")
    report["shape_scale"] = round(scale, 4)
    report["top_of_head"] = round(float(top), 3)
    report["joint_moves_m"] = {b: round((J[b] - rj[b]).length, 3) for b in MAIN_BONES}

    skel = build_skeleton(J, rig)
    report["unweighted_vertices"] = skin(shape, skel)
    pose_to_rig(shape, skel, J, rj)
    report["build"] = reshape(shape)
    report["shoulder_weights"] = arm_weights(shape, rj)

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
    report["checks"] = {o.name: fit_checks(o, rj) for o in lods}
    report["body_faces_dropped"] = {}
    for i, o in enumerate(lods):
        # Cut the overlaid short sleeves on the arm/torso boundary. The
        # sleeves brush the waist, so position alone cannot separate them.
        names, weights = read_weights(o)
        sleeve = weights[:, [name in ARM_BONES for name in names]].sum(axis=1)
        mask = o.data.color_attributes.new(name="Sleeve", type="FLOAT_COLOR", domain="POINT")
        rgba = np.ones((len(sleeve), 4), dtype=np.float32)
        rgba[:, 0] = smoothstep(sleeve, 0.25, 0.75)
        mask.data.foreach_set("color", rgba.ravel())
        o.data.color_attributes.active_color = mask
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
