"""Builds the street crowd inside Blender (run by build.mjs):
blender -b --factory-startup --python build_cast.py -- <recipe.json> <lead cache/unpacked> <lead cache/inputs> <out_dir> [ids,comma]

One GLB per person: a MakeHuman body (MPFB) dressed from the pinned assets, turned into the game rig's rest pose (arms
hanging, src/characters/rig.js), every part's texture baked into one atlas, at two levels of detail ('near', 'mid').
Joints are indices into the game's own bone list, so the runtime binds the mesh to the skeleton it already animates; the
person's joint positions are in the mesh extras ('rest'). Vertices carry a zone (ZONES) that says which garment they are,
so the game can dye each one."""
import bpy, sys, os, json, math, struct, addon_utils
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index("--") + 1:]
recipe_path, unpacked, inputs, out_dir = argv[:4]
only = set(argv[4].split(",")) if len(argv) > 4 and argv[4] else None
R = json.load(open(recipe_path))
SYS = "makehuman_system_assets/"
BROW_LIFT = 0.006 # m
ZONES = {"skin": 0, "top": 1, "bottom": 2, "hair": 3, "shoes": 4, "hat": 5, "eye": 6, "inner": 7}


def fail(msg):
    print("BUILD ERROR:", msg, flush=True)
    sys.exit(1)


def asset(ref):
    group, rest = ref.split("/", 1)
    for root in (os.path.join(unpacked, group), os.path.join(inputs, group)):
        p = os.path.join(root, rest)
        if os.path.isfile(p):
            return p
    fail(f"{ref} not found under tools/lead/cache; run pnpm lead:fetch")


if ".".join(str(x) for x in bpy.app.version[:2]) != R["blender_version"]:
    fail(f"Blender {bpy.app.version_string}, the recipe pins {R['blender_version']}")
if addon_utils.enable("bl_ext.user_default.mpfb", default_set=True, persistent=False) is None:
    fail("the MPFB extension is not installed (tools/lead/README.md)")
from bl_ext.user_default.mpfb.services.humanservice import HumanService

# ---- the game's rig (src/characters/rig.js): name, parent, rest position (x left, y up, z forward) ----------------------
RIG = R["rig"]          # written into the recipe copy by build.mjs from rig.js, so the two cannot drift apart
BI = {b[0]: i for i, b in enumerate(RIG)}
REST = {b[0]: np.array(b[2:5], float) for b in RIG}
MH = {"hips": "pelvis", "spine1": "spine_01", "spine2": "spine_02", "spine3": "spine_03", "neck": "neck_01", "head": "head"}
for n, s in (("L", "l"), ("R", "r")):
    MH.update({"clav" + n: "clavicle_" + s, "upperarm" + n: "upperarm_" + s, "forearm" + n: "lowerarm_" + s, "hand" + n: "hand_" + s,
               "thigh" + n: "thigh_" + s, "shin" + n: "calf_" + s, "foot" + n: "foot_" + s, "toe" + n: "ball_" + s})
CORE = list(MH)
FROM_MH = {v: k for k, v in MH.items()}
g3 = lambda v: np.array([v[0], v[2], -v[1]], float)     # Blender (z up, facing -y) to the game (y up, facing +z)


def quat_between(a, b):
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
    q = np.append(np.cross(a, b), 1 + a @ b)
    return q / np.linalg.norm(q)                       # x, y, z, w


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
                     aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz])


def qrot(q, v):
    u, w = np.asarray(q)[..., :3], np.asarray(q)[..., 3:4]
    t = 2 * np.cross(u, v)
    return v + w * t + np.cross(u, t)


def axis_q(ax, a):
    ax = np.asarray(ax, float) / np.linalg.norm(ax)
    return np.append(ax * math.sin(a / 2), math.cos(a / 2))


# ---- textures --------------------------------------------------------------------------------------------------------
def mhmat(path):
    """diffuse and normal map files a MakeHuman material names"""
    out = {}
    for line in open(path, encoding="utf8", errors="replace"):
        w = line.split()
        if len(w) >= 2 and w[0] in ("diffuseTexture", "normalmapTexture"):
            f = os.path.join(os.path.dirname(path), " ".join(w[1:]))
            if os.path.isfile(f):
                out[w[0]] = f
    return out


def mhclo_mat(path):
    for line in open(path, encoding="utf8", errors="replace"):
        w = line.split()
        if len(w) >= 2 and w[0] == "material":
            return os.path.join(os.path.dirname(path), " ".join(w[1:]))
    fail(f"{path} names no material")


def pixels(path, size, data=False):
    im = bpy.data.images.load(path)
    if data:
        im.colorspace_settings.name = "Non-Color"
    w, h = im.size
    k = min(1.0, size / max(w, h))
    if k < 1:
        im.scale(int(w * k), int(h * k))
    px = np.empty(im.size[0] * im.size[1] * 4, np.float32)
    im.pixels.foreach_get(px)
    px = px.reshape(im.size[1], im.size[0], 4).copy()
    bpy.data.images.remove(im)
    return px


def image(name, px, data=False):
    im = bpy.data.images.new(name, px.shape[1], px.shape[0], alpha=True, float_buffer=False)
    im.colorspace_settings.name = "Non-Color" if data else "sRGB"
    im.alpha_mode = "CHANNEL_PACKED"
    im.pixels.foreach_set(px.astype(np.float32).ravel())
    im.update()
    return im


to_lin = lambda c: np.where(c <= 0.04045, c / 12.92, ((np.maximum(c, 0) + 0.055) / 1.055) ** 2.4)
to_srgb = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 0) ** (1 / 2.4) - 0.055)


def uv_mask(o, faces, shape):
    """texels near the UV centres of these faces: which part of the texture a garment uses"""
    m = np.zeros(shape, bool)
    uv = o.data.uv_layers[0].data
    for p in o.data.polygons:
        if p.index in faces:
            c = [uv[i].uv for i in p.loop_indices]
            for a in c:
                for k in (0.15, 0.5, 0.85):
                    mx = sum(q[0] for q in c) / len(c)
                    my = sum(q[1] for q in c) / len(c)
                    x, y = a[0] * k + mx * (1 - k), a[1] * k + my * (1 - k)
                    m[int(y % 1 * (shape[0] - 1)), int(x % 1 * (shape[1] - 1))] = True
    return m


def repaired(px, patches):
    """plain cloth over a print: [x0, y0, x1, y1, dx, dy] takes the rectangle's texels from (dx, dy) away; shares of the
    texture, y down as in a paint program"""
    out = px.copy()
    h, w = px.shape[:2]
    for x0, y0, x1, y1, dx, dy in patches:
        xs, ys = np.arange(int(x0 * w), int(x1 * w)), np.arange(int((1 - y1) * h), int((1 - y0) * h))
        fade = lambda n: np.clip(np.minimum(np.arange(n), np.arange(n)[::-1]) / (0.08 * n), 0, 1)
        a = (fade(len(ys))[:, None] * fade(len(xs))[None, :])[..., None]
        src = px[np.ix_(ys - int(dy * h), xs + int(dx * w))]
        out[np.ix_(ys, xs)] = out[np.ix_(ys, xs)] * (1 - a) + src * a
    return out


def dyed(px, mask, mean=0.5, contrast=0.85):
    """neutral grey with the weave, folds and prints kept: its mean linear value is `mean`, so a dye multiplies it"""
    lum = to_lin(px[..., :3]) @ np.array([0.2126, 0.7152, 0.0722])
    use = lum[mask & (px[..., 3] > 0.5)]
    m = float(np.median(use)) if len(use) else float(lum.mean())
    g = np.clip(mean * (np.maximum(lum, 1e-4) / max(m, 1e-4)) ** contrast, 0.02, 0.95)
    out = px.copy()
    out[..., :3] = to_srgb(g)[..., None]
    return out


def knit(n=256, ribs=44):
    y, x = np.mgrid[0:n, 0:n] / n
    rib = 0.5 + 0.5 * np.cos(x * ribs * 2 * np.pi)
    st = 0.5 + 0.5 * np.cos((y * 70 + np.abs(((x * ribs) % 1) - 0.5) * 1.2) * 2 * np.pi)
    v = 0.30 + 0.24 * rib ** 0.6 + 0.08 * st * rib
    px = np.ones((n, n, 4), np.float32)
    px[..., :3] = to_srgb(v)[..., None]
    return px


def flat(v, n=8):
    px = np.ones((n, n, 4), np.float32)
    px[..., :3] = to_srgb(np.array(v))
    return px


# ---- hats: a dome fitted to the head by rays from its middle -------------------------------------------------------------
def make_hat(kind, body, rig):
    eye = rig.data.bones["head"].head_local
    vs = [v.co.copy() for v in body.data.vertices]
    head = [v for v in vs if v.z > eye.z + 0.02]
    top = max(v.z for v in head)
    skull = [v for v in head if v.z > top - 0.12]
    cy = (min(v.y for v in skull) + max(v.y for v in skull)) / 2
    bvh = BVHTree.FromPolygons(vs, [tuple(p.vertices) for p in body.data.polygons])
    H = top - eye.z
    # the rim's height: above the brow in front, over the tops of the ears, lower at the nape
    low = {"beanie": (0.40, 0.70), "cap": (0.48, 0.68), "hardhat": (0.52, 0.72)}[kind]
    nu, nv = 28, 9
    off = {"beanie": 0.011, "cap": 0.010, "hardhat": 0.026}[kind]
    c0 = Vector((0, cy, top - 0.115))
    grid = np.zeros((nv + 1, nu))
    dirs = {}
    for j in range(nv + 1):
        for i in range(nu):
            a = 2 * math.pi * i / nu
            front = 0.5 + 0.5 * math.cos(a)            # 1 at the brow (-y)
            rim = top - H * ((1 - low[0]) + (low[0] - 1 + low[1]) * 0 + (low[1] - low[0]) * (front - 1) * -0.6) * 0.92
            el0 = math.atan2(rim - c0.z, 0.092)
            el = el0 + (math.pi / 2 - el0) * (j / nv)
            d = Vector((math.sin(a) * math.cos(el), -math.cos(a) * math.cos(el), math.sin(el)))
            hit = bvh.ray_cast(c0 + d * 0.3, -d)[0]
            grid[j, i] = (hit - c0).length if hit else 0.09
            dirs[j, i] = d
    for _ in range(3 if kind != "hardhat" else 8):      # ears and hairline bumps out
        g = np.minimum(grid, 0.13)
        grid = 0.4 * g + 0.2 * (np.roll(g, 1, 1) + np.roll(g, -1, 1)) + 0.1 * (np.vstack([g[1:], g[-1:]]) + np.vstack([g[:1], g[:-1]]))
    verts, uvs, faces = [], [], []
    for j in range(nv + 1):
        t = j / nv
        extra = off
        if kind == "beanie":
            extra += 0.007 * (t < 0.26) + 0.022 * max(0, t - 0.55) ** 1.0
        for i in range(nu + 1):
            verts.append(c0 + dirs[j, i % nu] * (grid[j, i % nu] + extra))
            uvs.append((i / nu, t * 0.95))
    W = nu + 1
    for j in range(nv):
        for i in range(nu):
            faces.append((j * W + i, j * W + i + 1, (j + 1) * W + i + 1, (j + 1) * W + i))
    # the rim turns in to the head, so it has thickness; a cap's peak and a hard hat's brim go out from it
    base = len(verts)
    for i in range(nu + 1):
        verts.append(c0 + dirs[0, i % nu] * (grid[0, i % nu] - 0.004) - Vector((0, 0, 0.002)))
        uvs.append((i / nu, 0.0))
    for i in range(nu):
        faces.append((base + i, base + i + 1, i + 1, i))
    if kind != "beanie":
        base = len(verts)
        for r in (1, 2):
            for i in range(nu + 1):
                a = 2 * math.pi * (i % nu) / nu
                f = max(0.0, math.cos(a))
                reach = (0.074 * f ** 0.55 if f > 0.25 else 0.0) if kind == "cap" else 0.020 + 0.022 * f
                d = dirs[0, i % nu]
                flat_d = Vector((d.x, d.y, 0)).normalized()
                verts.append(verts[i] + flat_d * reach * r / 2 - Vector((0, 0, (0.012 if kind == "cap" else 0.006) * r / 2 * (f if kind == "cap" else 1))))
                uvs.append((i / nu, 0.02))
        for r in range(2):
            for i in range(nu):
                a = i if r == 0 else base + i
                b = base + (0 if r == 0 else W) + i
                faces.append((a, b, b + 1, a + 1) if r == 0 else (a, b, b + 1, a + 1))
    me = bpy.data.meshes.new("hat")
    me.from_pydata(verts, [], faces)
    uvl = me.uv_layers.new(name="UVMap")
    for p in me.polygons:
        for li, vi in zip(p.loop_indices, p.vertices):
            uvl.data[li].uv = uvs[vi]
    o = bpy.data.objects.new("hat", me)
    bpy.context.collection.objects.link(o)
    o.vertex_groups.new(name="head").add(range(len(verts)), 1.0, "REPLACE")
    # the bounds under which hair is hidden
    return o, (c0, dirs, grid, off, nu, nv)


def under_hat(p, hat, kind):
    c0, dirs, grid, off, nu, nv = hat
    d = p - c0
    r = d.length
    if r < 1e-6:
        return True
    a = math.atan2(d.x, -d.y) % (2 * math.pi)
    i = int(round(a / (2 * math.pi) * nu)) % nu
    return d.z / r >= dirs[0, i].z - 0.04


# ---- one person ------------------------------------------------------------------------------------------------------
def tri_count(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)


def select(*obs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]


def components(me):
    par = list(range(len(me.vertices)))

    def f(i):
        while par[i] != i:
            par[i] = par[par[i]]
            i = par[i]
        return i
    for e in me.edges:
        a, b = f(e.vertices[0]), f(e.vertices[1])
        if a != b:
            par[a] = b
    c = {}
    for i in range(len(par)):
        c.setdefault(f(i), []).append(i)
    return sorted(c.values(), key=lambda v: (-len(v), v[0]))


def delete_verts(o, idx):
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.verts[i] for i in idx], context="VERTS")
    bm.to_mesh(o.data)
    bm.free()


def person(P):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    addon_utils.enable("bl_ext.user_default.mpfb", default_set=True, persistent=False)
    male = P["sex"] == "m"
    macro = {"gender": 1.0 if male else 0.0, "age": P["age"], "muscle": P["muscle"], "weight": P["weight"], "proportions": P.get("proportions", 0.6),
             "height": P.get("height", 0.5), "cupsize": P.get("cup", 0.45), "firmness": 0.5, "race": dict(zip(("asian", "caucasian", "african"), P["race"]))}
    base = HumanService.create_human(mask_helpers=True, detailed_helpers=True, extra_vertex_groups=True, feet_on_ground=True, scale=0.1, macro_detail_dict=macro)
    HumanService.add_builtin_rig(base, "game_engine", import_weights=True)
    rig = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    parts = []      # (object, zone, albedo pixels, normal pixels or None, texel weight, triangle share)

    def add(ref, kind):
        before = set(bpy.data.objects)
        f = asset(ref)
        HumanService.add_mhclo_asset(f, base, asset_type=kind, subdiv_levels=0, material_type="GAMEENGINE")
        o = [x for x in bpy.data.objects if x not in before and x.type == "MESH"]
        if len(o) != 1:
            fail(f"{P['id']}: {ref} made {len(o)} meshes")
        return o[0], f

    def bake_mods(o):
        select(o)
        if o.data.shape_keys:
            bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
        for m in list(o.modifiers):
            if m.type == "ARMATURE":
                o.modifiers.remove(m)
            else:
                bpy.ops.object.modifier_apply(modifier=m.name)

    garments = {}
    for slot in ("top", "bottom"):
        garments.setdefault(P[slot], []).append(slot)
    clothes = [(k, slots, *add(R["assets"][k]["ref"], "Clothes")) for k, slots in garments.items()]
    shoes, shoes_f = add(SYS + f"clothes/{P['shoes']}/{P['shoes']}.mhclo", "Clothes")
    eyes, _ = add(SYS + "eyes/low-poly/low-poly.mhclo", "Eyes")
    brow = "eyebrow012" if male else "eyebrow006"
    brows, brows_f = add(SYS + f"eyebrows/{brow}/{brow}.mhclo", "Eyebrows")
    hair = add(SYS + f"hair/{P['hair']}/{P['hair']}.mhclo", "Hair") if P["hair"] else None
    fedora = add(SYS + "clothes/fedora01/fedora01.mhclo", "Clothes") if P.get("hat") == "fedora" else None

    # hats are fitted to the whole head, before anything hides parts of the body
    bake_mods(base)
    skin = mhmat(asset(SYS + f"skins/{P['skin']}/{P['skin']}.mhmat"))
    parts.append([base, "skin", pixels(skin["diffuseTexture"], 2048), None, 1.0, 3000])
    if P.get("hat") in ("beanie", "cap", "hardhat"):
        hat, dome = make_hat(P["hat"], base, rig)
        parts.append([hat, "hat", knit() if P["hat"] == "beanie" else flat([0.5] * 3), None, 0.8, 560])
        if hair:
            bake_mods(hair[0])
            gone = [v.index for v in hair[0].data.vertices if under_hat(v.co, dome, P["hat"])]
            delete_verts(hair[0], gone)
    if fedora:
        bake_mods(fedora[0])
        px = pixels(mhmat(mhclo_mat(fedora[1]))["diffuseTexture"], 1024)
        parts.append([fedora[0], "hat", dyed(px, np.ones(px.shape[:2], bool)), None, 0.7, 500])
    eye_px = pixels(mhmat(asset(SYS + f"eyes/materials/{P['eyes']}.mhmat"))["diffuseTexture"], 512)
    eye_px[..., 3] = 1
    bake_mods(eyes)
    parts.append([eyes, "eye", eye_px, None, 2.6, 190])
    bake_mods(brows)
    for v in brows.data.vertices:                       # the inner ends lifted: at rest nobody frowns
        v.co.z += BROW_LIFT * max(0.0, 1 - abs(v.co.x) / 0.055)
    bp = pixels(mhmat(mhclo_mat(brows_f))["diffuseTexture"], 512)
    bp[..., 3] = np.clip(bp[..., 3] * 2.0, 0, 1)
    bp[..., :3] = to_srgb(np.full(3, 0.35))
    parts.append([brows, "hair", bp, None, 2.4, 190])
    if hair and len(hair[0].data.vertices):
        bake_mods(hair[0])
        if hair[0].data.polygons:
            hp = pixels(mhmat(mhclo_mat(hair[1]))["diffuseTexture"], 1024)
            parts.append([hair[0], "hair", dyed(hp, np.ones(hp.shape[:2], bool), 0.42, 1.0), None, 1.0, 1700])
    for key, slots, o, f in clothes:
        bake_mods(o)
        comps = components(o.data)
        z = lambda c: sum(o.data.vertices[i].co.z for i in c) / len(c)
        waist = rig.data.bones["pelvis"].head_local.z
        if key == "work_m":
            zone = [("top" if i != 1 else "inner") for i, c in enumerate(comps)]
        else:
            seen = 0
            zone = []
            for c in comps:
                lower = z(c) < waist
                zone.append("bottom" if lower else ("inner" if seen else "top"))
                seen += not lower
            if len(comps) == 1:
                zone = ["bottom" if z(comps[0]) < waist else "top"]
        whole = key == "denim_m"          # one welded shirt and jeans: split at the belt
        vz = np.zeros(len(o.data.vertices), int)
        for c, zn in zip(comps, zone):
            for i in c:
                vz[i] = ZONES[zn]
        if whole:
            belt = waist + 0.035
            for v in o.data.vertices:
                vz[v.index] = ZONES["top" if v.co.z > belt else "bottom"]
        # garments the recipe does not take from this outfit
        keep = set()
        if "top" in slots:
            keep |= {ZONES["top"], ZONES["inner"]}
        if "bottom" in slots:
            keep.add(ZONES["bottom"])
        a = o.data.attributes.new("zone", "INT", "POINT")
        a.data.foreach_set("value", vz.astype(np.int32))
        gone = [i for i in range(len(vz)) if vz[i] not in keep]
        if gone:
            delete_verts(o, gone)
        tex = mhmat(mhclo_mat(f))
        px = repaired(pixels(tex["diffuseTexture"], 1024), R["assets"][key].get("patch", []))
        if R["assets"][key]["dye"]:
            # each garment is levelled by itself: a white shirt and dark jeans in one texture both come out mid grey
            out = px.copy()
            zs = np.zeros(len(o.data.vertices), np.int32)
            o.data.attributes["zone"].data.foreach_get("value", zs)
            best = np.full(px.shape[:2], -1)
            from mathutils.kdtree import KDTree
            for zn in sorted(set(zs.tolist())):
                fs = {p.index for p in o.data.polygons if zs[p.vertices[0]] == zn}
                m = uv_mask(o, fs, px.shape[:2])
                grown = m.copy()
                for _ in range(14):
                    g = grown.copy()
                    g[1:] |= grown[:-1]; g[:-1] |= grown[1:]; g[:, 1:] |= grown[:, :-1]; g[:, :-1] |= grown[:, 1:]
                    grown = g
                d = dyed(px, m)
                w = grown & (best < 0)
                out[w] = d[w]
                best[w] = zn
            rest = best < 0
            out[rest] = dyed(px, np.ones(px.shape[:2], bool))[rest]
            px = out
        nm = pixels(tex["normalmapTexture"], 1024, True) if "normalmapTexture" in tex else None
        parts.append([o, None, px, nm, 0.9, 2300 / len(clothes) if len(clothes) > 1 else 2700])
    bake_mods(shoes)
    st = mhmat(mhclo_mat(shoes_f))
    parts.append([shoes, "shoes", pixels(st["diffuseTexture"], 512), None, 0.55, 620])

    # ---- the game's rest pose: arms down, legs straight, the same leg length for everybody ----
    B = {k: g3(rig.data.bones[v].head_local) for k, v in MH.items()}
    leg = np.mean([np.linalg.norm(B["shin" + n] - B["thigh" + n]) + np.linalg.norm(B["foot" + n] - B["shin" + n]) for n in "LR"])
    want_leg = np.linalg.norm(REST["shinL"] - REST["thighL"]) + np.linalg.norm(REST["footL"] - REST["shinL"])
    s = want_leg / leg
    child = {**{"upperarm" + n: "forearm" + n for n in "LR"}, **{"forearm" + n: "hand" + n for n in "LR"}, **{"thigh" + n: "shin" + n for n in "LR"}, **{"shin" + n: "foot" + n for n in "LR"}}
    Q, J = {}, {}
    ident = np.array([0, 0, 0, 1.0])
    parent = {b[0]: b[1] for b in RIG}
    for k in [b[0] for b in RIG if b[0] in MH]:
        p = parent[k]
        J[k] = B[k] * s if p is None else J[p] + qrot(Q[p], (B[k] - B[p]) * s)
        n = k[-1]
        if k in child:
            Q[k] = quat_between(B[child[k]] - B[k], REST[child[k]] - REST[k])
        elif k.startswith("hand"):
            Q[k] = quat_between(g3(rig.data.bones["middle_01_" + n.lower()].head_local) - B[k], np.array([0.02 * (1 if n == "L" else -1), -1, 0.06]))
        elif k.startswith("foot"):
            d = (B["toe" + n] - B[k]) * np.array([1, 0, 1])
            Q[k] = quat_between(d, np.array([0.05 * (1 if n == "L" else -1), 0, 1.0]))
        elif k.startswith("toe"):
            Q[k] = Q["foot" + n]
        else:
            Q[k] = ident
    # every deform bone: its rotation, its joint now and where the joint goes
    bones = [b.name for b in rig.data.bones]
    bq, b0, b1, owner = {}, {}, {}, {}
    for b in rig.data.bones:
        nm = b.name
        b0[nm] = g3(b.head_local)
        if nm in FROM_MH:
            k = FROM_MH[nm]
            bq[nm], b1[nm], owner[nm] = Q[k], J[k], k
        elif b.parent is None:
            bq[nm], b1[nm], owner[nm] = ident, b0[nm] * s, "hips"
        else:                                             # fingers: relaxed, each joint a little more closed
            pn = b.parent.name
            b1[nm] = b1[pn] + qrot(bq[pn], (b0[nm] - b0[pn]) * s)
            owner[nm] = owner[pn]
            sg = 1 if nm.endswith("_l") else -1
            thumb = nm.startswith("thumb")
            curl = 0.12 if thumb else {"index": 0.24, "middle": 0.30, "ring": 0.35, "pinky": 0.40}.get(nm.split("_")[0], 0)
            bq[nm] = qmul(axis_q([0, 0, 1], -sg * curl), bq[pn])
    order = {n: i for i, n in enumerate(bones)}
    BQ = np.array([bq[n] for n in bones]); P0 = np.array([b0[n] for n in bones]); P1 = np.array([b1[n] for n in bones])
    # dual quaternions: rotation about each joint, then to its new place (the scale is applied first)
    T = P1 - qrot(BQ, P0 * s)
    D = np.array([0.5 * qmul(np.append(t, 0), q) for t, q in zip(T, BQ)])
    hips_z, thigh = J["thighL"][2], J["thighL"][1]
    lowest = []
    for part in parts:
        o = part[0]
        me = o.data
        names = {g.index: g.name for g in o.vertex_groups}
        n = len(me.vertices)
        W = np.zeros((n, len(bones)))
        for v in me.vertices:
            for g in v.groups:
                j = order.get(names.get(g.group))
                if j is not None:
                    W[v.index, j] += g.weight
        tot = W.sum(1, keepdims=True)
        W = np.where(tot > 1e-6, W / np.maximum(tot, 1e-6), 0)
        W[tot[:, 0] <= 1e-6, order["head" if o.name != base.name else "pelvis"]] = 1
        X = np.array([g3(o.matrix_world @ v.co) for v in me.vertices]) * s
        ref = BQ[np.argmax(W, 1)]
        sg = np.sign(ref @ BQ.T); sg[sg == 0] = 1
        q = np.einsum("vj,jk->vk", W * sg, BQ); d = np.einsum("vj,jk->vk", W * sg, D)
        L = np.linalg.norm(q, axis=1, keepdims=True); q /= L; d /= L
        t = 2 * (q[:, 3:] * d[:, :3] - d[:, 3:] * q[:, :3] + np.cross(q[:, :3], d[:, :3]))
        Y = qrot(q, X) + t
        part.append(Y)
        G = np.zeros((n, len(RIG)))
        for j, nm in enumerate(bones):
            G[:, BI[owner[nm]]] += W[:, j]
        part.append(G)
        if o is shoes:
            lowest.append(Y[:, 1].min())
    # stand the soles on the ground, the ankles and hips at the rig's heights
    low = lowest[0]
    ankle = np.mean([J["foot" + n][1] for n in "LR"]) - low
    lift = REST["footL"][1] - ankle

    def settle(Y):
        Y = Y - np.array([0, low, hips_z])
        h = Y[:, 1]
        k = np.clip((h - ankle) / 0.12, 0, 1)            # above the ankle everything moves by `lift`; below it the foot is flattened to fit
        Y[:, 1] = np.where(h > ankle, h + lift, h * (REST["footL"][1] / ankle))
        return Y
    J = {k: settle(v[None])[0] for k, v in J.items()}
    J["hips"] = np.array([0, REST["hips"][1], 0.0])
    for part in parts:
        o, Y = part[0], settle(part[6])
        co = np.stack([Y[:, 0], -Y[:, 2], Y[:, 1]], 1)
        o.matrix_world.identity()
        o.parent = None
        o.data.vertices.foreach_set("co", co.astype(np.float32).ravel())
        o.vertex_groups.clear()
        G = part[7]
        for j in np.flatnonzero(G.any(0)):
            g = o.vertex_groups.new(name=RIG[j][0])
            for i in np.flatnonzero(G[:, j] > 0.004):
                g.add([int(i)], float(G[i, j]), "REPLACE")
        o.data.update()

    # ---- detail, one mesh, one atlas ----
    ob = []
    for part in parts:
        o, zone, px, nm, texel, share = part[:6]
        if zone is not None:
            a = o.data.attributes.new("zone", "INT", "POINT")
            a.data.foreach_set("value", np.full(len(o.data.vertices), ZONES[zone], np.int32))
        n = tri_count(o)
        if n > share:
            m = o.modifiers.new("d", "DECIMATE")
            m.ratio = share / n
            select(o)
            bpy.ops.object.modifier_apply(modifier="d")
        o.data.uv_layers[0].name = "src"
        o.data.uv_layers[0].active = True
        for extra in list(o.data.uv_layers)[1:]:
            o.data.uv_layers.remove(extra)
        for i in range(len(o.data.color_attributes) - 1, -1, -1):
            o.data.color_attributes.remove(o.data.color_attributes[i])
        a = o.data.attributes.new("texel", "FLOAT", "POINT")
        a.data.foreach_set("value", np.full(len(o.data.vertices), texel, np.float32))
        mat = bpy.data.materials.new(o.name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        uv = nt.nodes.new("ShaderNodeUVMap"); uv.uv_map = "src"
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        col, alp = nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeTexImage")
        col.name, alp.name = "col", "alp"
        rgb = px.copy(); rgb[..., 3] = 1
        a3 = np.ones_like(px); a3[..., :3] = px[..., 3:4]
        col.image, alp.image = image(o.name + "_c", rgb), image(o.name + "_a", a3, True)
        emi = nt.nodes.new("ShaderNodeEmission"); emi.name = "emi"
        bs = nt.nodes.new("ShaderNodeBsdfDiffuse"); bs.name = "bsdf"
        for t in (col, alp):
            nt.links.new(uv.outputs[0], t.inputs[0])
        if nm is not None:
            ti = nt.nodes.new("ShaderNodeTexImage"); ti.image = image(o.name + "_n", nm, True)
            nn = nt.nodes.new("ShaderNodeNormalMap"); nn.uv_map = "src"
            nt.links.new(uv.outputs[0], ti.inputs[0]); nt.links.new(ti.outputs[0], nn.inputs["Color"]); nt.links.new(nn.outputs[0], bs.inputs["Normal"])
        tgt = nt.nodes.new("ShaderNodeTexImage"); tgt.name = "bake"
        out.name = "out"
        o.data.materials.clear()
        o.data.materials.append(mat)
        for p in o.data.polygons:
            p.material_index = 0
            p.use_smooth = True
        ob.append(o)
    select(*ob)
    bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    me = o.data
    # head and hands get more of the atlas than sleeves and legs
    lay = me.uv_layers.new(name="atlas")
    me.uv_layers.active = lay
    lay.active_render = True
    src = np.empty(len(me.loops) * 2, np.float32); me.uv_layers["src"].data.foreach_get("uv", src)
    lay.data.foreach_set("uv", src)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    lv = np.empty(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", lv)
    tx = np.empty(len(me.vertices), np.float32); me.attributes["texel"].data.foreach_get("value", tx)
    zone = np.empty(len(me.vertices), np.int32); me.attributes["zone"].data.foreach_get("value", zone)
    lay = me.uv_layers["atlas"]
    uv = np.empty(len(me.loops) * 2, np.float32); lay.data.foreach_get("uv", uv); uv = uv.reshape(-1, 2)
    headg = o.vertex_groups["head"].index
    hw = np.zeros(len(me.vertices))
    for v in me.vertices:
        for g in v.groups:
            if g.group == headg:
                hw[v.index] = g.weight
    # scale whole islands: an island belongs to the head if most of it does
    par = list(range(len(me.polygons)))

    def root(i):
        while par[i] != i:
            par[i] = par[par[i]]; i = par[i]
        return i
    edge = {}
    for p in me.polygons:
        li = list(p.loop_indices)
        for a, b in zip(li, li[1:] + li[:1]):
            k = tuple(sorted(((lv[a], round(float(src[a * 2]), 5), round(float(src[a * 2 + 1]), 5)), (lv[b], round(float(src[b * 2]), 5), round(float(src[b * 2 + 1]), 5)))))
            if k in edge:
                par[root(p.index)] = root(edge[k])
            else:
                edge[k] = p.index
    isl = {}
    for p in me.polygons:
        isl.setdefault(root(p.index), []).append(p)
    for ps in isl.values():
        li = np.array([l for p in ps for l in p.loop_indices])
        vi = lv[li]
        k = float(tx[vi].mean())
        if zone[vi[0]] == ZONES["skin"]:
            k = 2.0 if hw[vi].mean() > 0.4 else 0.9
        uv[li] *= k
    lay.data.foreach_set("uv", uv.ravel())
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, scale=True, merge_overlap=False, margin_method="FRACTION", margin=0.004, shape_method="CONCAVE")
    bpy.ops.object.mode_set(mode="OBJECT")

    # ---- bake ----
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.use_denoising = False
    sc.cycles.seed = 1
    sc.world = bpy.data.worlds.new("w")
    N = R["atlas"]

    def bake(kind, data, samples=1):
        im = bpy.data.images.new("bake_" + kind, N, N, alpha=False, float_buffer=True)
        im.colorspace_settings.name = "Non-Color" if data else "Linear Rec.709"
        for m in me.materials:
            nt = m.node_tree
            nt.nodes["bake"].image = im
            nt.nodes.active = nt.nodes["bake"]
            for l in list(nt.nodes["out"].inputs[0].links):
                nt.links.remove(l)
            if kind in ("col", "alp"):
                nt.links.new(nt.nodes[kind].outputs[0], nt.nodes["emi"].inputs[0])
                nt.links.new(nt.nodes["emi"].outputs[0], nt.nodes["out"].inputs[0])
            else:
                nt.links.new(nt.nodes["bsdf"].outputs[0], nt.nodes["out"].inputs[0])
        sc.cycles.samples = samples
        select(o)
        bpy.ops.object.bake(type={"nrm": "NORMAL", "ao": "AO"}.get(kind, "EMIT"), margin=6, margin_type="EXTEND", use_clear=True)
        px = np.empty(N * N * 4, np.float32); im.pixels.foreach_get(px)
        return px.reshape(N, N, 4)[..., :3].copy()
    col, alp, nrm = bake("col", False), bake("alp", True), bake("nrm", True)
    sc.world.light_settings.distance = 0.25
    ao = bake("ao", True, 24)
    col = np.clip(col * (0.42 + 0.58 * np.clip(ao, 0, 1) ** 0.8), 0, 1)
    rgba = np.ones((N, N, 4), np.float32)
    rgba[..., :3] = to_srgb(col)
    rgba[..., 3] = np.clip(alp[..., 0], 0, 1)
    n3 = np.ones((N, N, 4), np.float32); n3[..., :3] = nrm

    def encode(px, name, data, size):
        im = image(name, px, data)
        if size != N:
            im.scale(size, size)
        f = os.path.join(out_dir, f"{P['id']}_{name}.webp")
        sc.render.image_settings.file_format = "WEBP"
        sc.render.image_settings.color_mode = "RGBA" if name == "albedo" else "RGB"
        sc.render.image_settings.quality = R["jpeg_quality"]
        sc.view_settings.view_transform = "Raw" if data else "Standard"
        im.file_format = "WEBP"
        im.save(filepath=f, quality=R["jpeg_quality"])
        b = open(f, "rb").read()
        os.remove(f)
        return b
    tex = [encode(rgba, "albedo", False, N), encode(n3, "normal", True, R["normal"])]

    # ---- the two meshes ----
    meshes = []
    for lod in ("near", "mid"):
        c = o.copy(); c.data = o.data.copy(); bpy.context.collection.objects.link(c)
        n = tri_count(c)
        want = R["decimate"][lod]
        if n > want:
            m = c.modifiers.new("d", "DECIMATE"); m.ratio = want / n
            select(c); bpy.ops.object.modifier_apply(modifier="d")
        meshes.append(extract(c, lod, col))
    rest = {k: [round(float(x), 5) for x in v] for k, v in J.items()}
    write_glb(os.path.join(out_dir, P["id"] + ".glb"), meshes, tex, {"id": P["id"], "sex": P["sex"], "rest": rest, "scale": round(float(s), 5), "hat": P.get("hat")})
    print("CAST", P["id"], "near", meshes[0]["tris"], "mid", meshes[1]["tris"], "tex", [len(t) for t in tex], "leg scale %.3f" % s,
          "head %.2f" % J["head"][1], "shoulder %.3f" % J["upperarmL"][0], flush=True)


def extract(o, lod, col):
    me = o.data
    me.calc_loop_triangles()
    nl = len(me.loops)
    lv = np.empty(nl, np.int32); me.loops.foreach_get("vertex_index", lv)
    uv = np.empty(nl * 2, np.float32); me.uv_layers["atlas"].data.foreach_get("uv", uv); uv = uv.reshape(-1, 2)
    co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    no = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get("normal", no); no = no.reshape(-1, 3)
    zone = np.empty(len(me.vertices), np.int32); me.attributes["zone"].data.foreach_get("value", zone)
    tl = np.empty(len(me.loop_triangles) * 3, np.int32); me.loop_triangles.foreach_get("loops", tl)
    key = np.concatenate([lv[:, None], np.round(uv * 8192).astype(np.int64)], 1)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.ravel()
    vi = lv[first]
    names = {g.index: BI[g.name] for g in o.vertex_groups}
    J, W = np.zeros((len(me.vertices), 4), np.uint8), np.zeros((len(me.vertices), 4))
    for v in me.vertices:
        g = sorted(((g.weight, names[g.group]) for g in v.groups), reverse=True)[:4]
        for k, (w, j) in enumerate(g):
            J[v.index, k], W[v.index, k] = j, w
    W /= np.maximum(W.sum(1, keepdims=True), 1e-6)
    Wq = np.round(W * 255).astype(int); Wq[:, 0] += 255 - Wq.sum(1)
    game = lambda a: np.stack([a[:, 0], a[:, 2], -a[:, 1]], 1).astype(np.float32)
    N = col.shape[0]
    u = uv[first]
    m = {"name": lod, "tris": len(tl) // 3, "idx": inv[tl].astype(np.uint16), "POSITION": game(co[vi]), "NORMAL": np.round(np.pad(game(no[vi]), ((0, 0), (0, 1))) * 127).astype(np.int8),
         "TEXCOORD_0": np.stack([u[:, 0], 1 - u[:, 1]], 1).astype(np.float32), "JOINTS_0": J[vi], "WEIGHTS_0": Wq[vi].astype(np.uint8),
         "_ZONE": np.pad(zone[vi][:, None], ((0, 0), (0, 3))).astype(np.uint8)}
    if len(first) > 65535:
        fail("too many vertices for 16-bit indices")
    if lod == "mid":                                   # the far crowd has no texture: the atlas colour at each vertex (linear)
        c = col[np.clip((u[:, 1] * N).astype(int), 0, N - 1), np.clip((u[:, 0] * N).astype(int), 0, N - 1)]
        m["COLOR_0"] = np.round(np.pad(np.clip(c, 0, 1), ((0, 0), (0, 1)), constant_values=1) * 65535).astype(np.uint16)
    return m


def write_glb(path, meshes, tex, extras):
    CT = {np.dtype(np.float32): 5126, np.dtype(np.uint16): 5123, np.dtype(np.uint8): 5121, np.dtype(np.int8): 5120}
    j = {"asset": {"version": "2.0", "generator": "tools/cast"}, "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [], "accessors": [], "bufferViews": [], "buffers": [{}],
         "extensionsUsed": ["EXT_texture_webp", "KHR_mesh_quantization"], "extensionsRequired": ["EXT_texture_webp", "KHR_mesh_quantization"], "extras": extras,
         "materials": [{"name": "cast", "alphaMode": "MASK", "alphaCutoff": 0.5, "doubleSided": True, "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0, "roughnessFactor": 0.8}, "normalTexture": {"index": 1}}],
         "textures": [{"extensions": {"EXT_texture_webp": {"source": i}}} for i in range(2)], "images": []}
    buf = bytearray()

    def view(b, target=None):
        while len(buf) % 4:
            buf.append(0)
        v = {"buffer": 0, "byteOffset": len(buf), "byteLength": len(b)}
        if target:
            v["target"] = target
        buf.extend(b); j["bufferViews"].append(v)
        return len(j["bufferViews"]) - 1
    for m in meshes:
        at = {}
        for k in ("POSITION", "NORMAL", "TEXCOORD_0", "JOINTS_0", "WEIGHTS_0", "_ZONE", "COLOR_0"):
            if k not in m:
                continue
            a = m[k]
            comps = a.shape[1]
            ac = {"bufferView": view(a.tobytes(), 34962), "componentType": CT[a.dtype], "count": len(a), "type": f"VEC{comps}"}
            if k in ("NORMAL", "WEIGHTS_0", "COLOR_0"):
                ac["normalized"] = True
            if k == "NORMAL":
                ac["type"] = "VEC3"; j["bufferViews"][-1]["byteStride"] = 4
            if k == "POSITION":
                ac["min"], ac["max"] = a.min(0).tolist(), a.max(0).tolist()
            j["accessors"].append(ac); at[k] = len(j["accessors"]) - 1
        j["accessors"].append({"bufferView": view(m["idx"].tobytes(), 34963), "componentType": 5123, "count": len(m["idx"]), "type": "SCALAR"})
        j["meshes"].append({"name": m["name"], "primitives": [{"attributes": at, "indices": len(j["accessors"]) - 1, "material": 0}]})
        j["scenes"][0]["nodes"].append(len(j["nodes"])); j["nodes"].append({"name": m["name"], "mesh": len(j["meshes"]) - 1})
    for b in tex:
        j["images"].append({"bufferView": view(b), "mimeType": "image/webp"})
    while len(buf) % 4:
        buf.append(0)
    j["buffers"][0]["byteLength"] = len(buf)
    t = json.dumps(j, separators=(",", ":")).encode(); t += b" " * (-len(t) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(t) + len(buf)) + struct.pack("<I4s", len(t), b"JSON") + t + struct.pack("<I4s", len(buf), b"BIN\0") + bytes(buf))


for P in R["people"]:
    if only is None or P["id"] in only:
        person(P)
print("BUILD OK", flush=True)
