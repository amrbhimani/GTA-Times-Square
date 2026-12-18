"""Stage 2 (build) of the lead pipeline, run by build.mjs inside Blender:
blender -b --factory-startup --python build_character.py -- <recipe.json> <cache/unpacked> <cache/inputs> <out_dir>

Builds the MakeHuman character with the MPFB extension from the pinned asset files named in recipe.json, bakes MakeHuman's
mask modifiers into the meshes (they hide the helper geometry and the body under the clothes), rebuilds every material
from its textures (resized and tinted as the recipe says; the exporter encodes them) and writes <out_dir>/lead.glb and
<out_dir>/character.json. Fails on the first input or tool that does not match the recipe."""
import bpy, sys, os, json, hashlib, addon_utils
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index("--") + 1:]
recipe_path, unpacked, inputs, out_dir = argv
recipe_all = json.load(open(recipe_path))
recipe = recipe_all["character"]


def fail(msg):
    print("BUILD ERROR:", msg, flush=True)
    sys.exit(1)


def asset(ref):
    """'<lock group>/<path>' -> file in the unpacked zip of that group, or the downloaded file itself."""
    group, rest = ref.split("/", 1)
    for root in (os.path.join(unpacked, group), os.path.join(inputs, group)):
        p = os.path.join(root, rest)
        if os.path.isfile(p):
            return p
    fail(f"input file {ref} not found under tools/lead/cache; run pnpm lead:fetch")


# ---- toolchain ------------------------------------------------------------------------------------------------------
want = tuple(int(x) for x in recipe["blender_version"].split("."))
if bpy.app.version[:len(want)] != want:
    fail(f"Blender {bpy.app.version_string}, the recipe pins {recipe['blender_version']}")

mod = addon_utils.enable("bl_ext.user_default.mpfb", default_set=True, persistent=False)
if mod is None:
    fail("the MPFB extension is not installed in Blender's user_default repository (see tools/lead/README.md)")
installed = os.path.dirname(mod.__file__)
pinned = os.path.join(unpacked, "mpfb")
# The installed extension must be byte-identical to the pinned zip: MPFB's base mesh, targets, rig and weights decide
# the character. Python caches are the only files allowed to differ.
diff = []
for root, dirs, files in os.walk(pinned):
    dirs[:] = sorted(d for d in dirs if d != "__pycache__")
    for f in sorted(files):
        if f == ".sha256":
            continue
        a = os.path.join(root, f)
        b = os.path.join(installed, os.path.relpath(a, pinned))
        if not os.path.isfile(b) or hashlib.sha256(open(a, "rb").read()).digest() != hashlib.sha256(open(b, "rb").read()).digest():
            diff.append(os.path.relpath(a, pinned))
if diff:
    fail(f"installed MPFB at {installed} differs from the pinned {recipe['mpfb_version']} zip in {len(diff)} files "
         f"(first: {diff[:5]}). Install tools/lead/cache/inputs/mpfb/add-on-mpfb-v{recipe['mpfb_version']}.zip in Blender.")

from bl_ext.user_default.mpfb.services.humanservice import HumanService
from bl_ext.user_default.mpfb.services.targetservice import TargetService

# ---- character ------------------------------------------------------------------------------------------------------
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)

base = HumanService.create_human(mask_helpers=True, detailed_helpers=True, extra_vertex_groups=True,
                                 feet_on_ground=True, scale=0.1, macro_detail_dict=recipe["macro"])
targets_root = os.path.join(installed, "data", "targets")
for rel_t, weight in recipe.get("targets", {}).items():
    t_path = os.path.join(targets_root, rel_t)
    if not os.path.isfile(t_path):
        fail(f"MPFB target not found: {t_path}")
    TargetService.load_target(base, t_path, weight=float(weight))
if recipe.get("targets"):
    dg_t = bpy.context.evaluated_depsgraph_get()
    dg_t.update()
    ev = base.evaluated_get(dg_t).to_mesh()
    min_z = min((base.matrix_world @ v.co).z for v in ev.vertices)
    base.evaluated_get(dg_t).to_mesh_clear()
    base.location.z -= min_z
HumanService.set_character_skin(asset(recipe["skin"]), base, skin_type="GAMEENGINE", material_instances=False)
HumanService.add_builtin_rig(base, recipe["rig"], import_weights=True)
rig = next(o for o in bpy.data.objects if o.type == "ARMATURE")
if len(rig.data.bones) != recipe["rig_bones"]:
    fail(f"rig {recipe['rig']} has {len(rig.data.bones)} bones, the recipe expects {recipe['rig_bones']}")
rig.name = rig.data.name = recipe["armature_name"]

objects = {}
for part in recipe["parts"]:
    if part["kind"] == "Body":
        objects[part["name"]] = base
        continue
    before = set(bpy.data.objects)
    HumanService.add_mhclo_asset(asset(part["asset"]), base, asset_type=part["kind"], subdiv_levels=0, material_type="GAMEENGINE")
    new = [o for o in bpy.data.objects if o not in before and o.type == "MESH"]
    if len(new) != 1:
        fail(f"part {part['name']}: MPFB made {len(new)} meshes from {part['asset']}, expected 1")
    objects[part["name"]] = new[0]
strays = [o.name for o in bpy.data.objects if o.type == "MESH" and o not in objects.values()]
if strays:
    fail(f"meshes not named by the recipe: {strays}")

# ---- bake modifiers -------------------------------------------------------------------------------------------------
# Shape keys (MPFB's macro targets) are folded into the mesh first: Blender cannot apply a modifier to a mesh with keys.
for name, o in objects.items():
    bpy.context.view_layer.objects.active = o
    with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o]):
        if o.data.shape_keys:
            bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
        for m in list(o.modifiers):
            if m.type != "ARMATURE":
                bpy.ops.object.modifier_apply(modifier=m.name)
    left = [m.type for m in o.modifiers]
    if left != ["ARMATURE"]:
        fail(f"part {name}: modifiers left after baking: {left}")
    o.name = o.data.name = "lead_" + name


# ---- footwear soles -------------------------------------------------------------------------------------------------
# The clips put the foot down flat, so the footwear's underside at rest must be one flat plane under the heel and the
# ball, on the ground. Measured with rays cast straight up through the footwear: per 5 mm slice along the foot, seven
# rays across its width, the lowest hit is the underside there.
def sole(o, side, dg):
    sign = 1 if side == "l" else -1
    ankle = rig.matrix_world @ rig.data.bones["foot_" + side].head_local
    ball = rig.matrix_world @ rig.data.bones["ball_" + side].head_local
    mesh = o.evaluated_get(dg).to_mesh()
    vs = [o.matrix_world @ v.co for v in mesh.vertices]
    bvh = BVHTree.FromPolygons(vs, [tuple(p.vertices) for p in mesh.polygons])
    foot = [p for p in vs if p.x * sign > 0 and p.z < ankle.z]      # below the ankle joint, this side
    if not foot:
        fail(f"footwear {o.name} has no vertices below the {side} ankle")
    fwd = [-p.y for p in foot]                                         # MakeHuman faces -Y in Blender
    back, front = min(fwd), max(fwd)
    step = 0.005
    under = []
    s = back + step / 2
    while s < front:
        xs = [p.x for p, f in zip(foot, fwd) if abs(f - s) < step]
        lo = None
        if xs:
            x0, x1 = min(xs), max(xs)
            for k in range(1, 8):
                hit = bvh.ray_cast(Vector((x0 + (x1 - x0) * k / 8, -s, -1.0)), Vector((0.0, 0.0, 1.0)), 2.0)[0]
                if hit is not None and (lo is None or hit.z < lo):
                    lo = hit.z
        if lo is not None:
            under.append((s, lo))
        s += step
    sb = -ball.y
    heel = min(z for s, z in under if s <= back + 0.03)               # the heel: the rear 3 cm
    ball_z = min(z for s, z in under if abs(s - sb) <= 0.015)         # the ball: 1.5 cm either side of the ball joint
    tip = under[-1][1]                                                 # the toe tip: the front-most slice
    waist = [z for s, z in under if back + 0.03 < s < sb - 0.015]
    r = lambda x: round(x, 4)
    return {"ground_m": r(min(z for s, z in under)), "heel_m": r(heel), "ball_m": r(ball_z), "toe_tip_m": r(tip),
            "heel_to_ball_m": r(abs(heel - ball_z)), "toe_spring_m": r(tip - ball_z),
            "waist_recess_m": r(max(waist) - max(heel, ball_z)) if waist else 0.0,
            "length_m": r(front - back), "slices": len(under)}


limits = recipe_all["budgets"]["sole"]
footwear = objects[recipe_all["budgets"]["footwear_part"]]
dg = bpy.context.evaluated_depsgraph_get()
soles = {side: sole(footwear, side, dg) for side in ("l", "r")}
for side, m in soles.items():
    bad = []
    if abs(m["ground_m"]) > limits["ground_max_m"]:
        bad.append(f"lowest point y {m['ground_m']:+.4f} m, more than {limits['ground_max_m']} m off the ground")
    if m["heel_to_ball_m"] > limits["heel_to_ball_max_m"]:
        bad.append(f"heel {m['heel_m']:+.4f} m and ball {m['ball_m']:+.4f} m differ by more than {limits['heel_to_ball_max_m']} m")
    if m["toe_spring_m"] > limits["toe_spring_max_m"]:
        bad.append(f"toe tip {m['toe_tip_m']:+.4f} m is {m['toe_spring_m']:.4f} m above the ball, more than {limits['toe_spring_max_m']} m")
    if bad:
        fail(f"footwear {footwear.name} ({side} foot) is not flat on the ground at rest: {'; '.join(bad)}. Pick flatter "
             f"footwear in recipe.json or flatten it in the build.")
    print(f"sole {side}: " + ", ".join(f"{k} {v}" for k, v in m.items()), flush=True)


# ---- materials and textures ------------------------------------------------------------------------------------------
def source_images(mat):
    """The diffuse and normal-map images MPFB wired into its game-engine material."""
    links = mat.node_tree.links
    diffuse = normal = None
    for l in links:
        if l.from_node.type == "TEX_IMAGE" and l.to_node.type == "BSDF_PRINCIPLED" and l.to_socket.name == "Base Color":
            diffuse = l.from_node.image
        if l.from_node.type == "TEX_IMAGE" and l.to_node.type == "NORMAL_MAP":
            normal = l.from_node.image
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    return diffuse, normal, bsdf.inputs["Roughness"].default_value


def process(img, out_name, size_max, tint, colorspace):
    """An in-memory copy of the texture, resized to at most size_max and tinted. The glTF exporter encodes it: JPEG at
    the recipe's quality, or PNG when the material reads its alpha (hair cards and eyes)."""
    w, h = img.size
    if w == 0:
        fail(f"texture {img.filepath} could not be read")
    scale = min(1.0, size_max / max(w, h))
    src = img.copy()
    if scale < 1.0:
        src.scale(int(w * scale), int(h * scale))
    # A generated image (no file behind it) so the exporter encodes these pixels under this name.
    work = bpy.data.images.new(out_name, src.size[0], src.size[1], alpha=True)
    work.colorspace_settings.name = colorspace
    px = np.empty(len(src.pixels), dtype=np.float32)
    src.pixels.foreach_get(px)
    work.pixels.foreach_set(px)
    bpy.data.images.remove(src)
    if tint:
        px = px.reshape(-1, 4)
        grey = px[:, :3] @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)   # Rec. 709 luma
        px[:, :3] = (px[:, :3] * (1 - tint["desaturate"]) + grey[:, None] * tint["desaturate"]) * tint["value"]
        work.pixels.foreach_set(px.ravel())
    return work


for part in recipe["parts"]:
    o = objects[part["name"]]
    if len(o.data.materials) != 1:
        fail(f"part {part['name']}: {len(o.data.materials)} materials, expected 1")
    diffuse, normal, roughness = source_images(o.data.materials[0])
    if diffuse is None:
        fail(f"part {part['name']}: no diffuse texture in its MakeHuman material")
    alpha = part["surface"] == "alpha_tested"
    mat = bpy.data.materials.new("lead_" + part["name"])
    mat.use_backface_culling = not part["double_sided"]
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Roughness"].default_value = part.get("roughness", roughness)
    bsdf.inputs["Metallic"].default_value = 0.0
    if "specular" in part:
        bsdf.inputs["Specular IOR Level"].default_value = part["specular"]
    tex = nt.nodes.new("ShaderNodeTexImage")
    # Image names carry no "lead_" prefix: Godot names the textures it extracts "<glb name>_<image name>".
    tex.image = process(diffuse, f"{part['name']}_albedo", part["texture_max"], part.get("tint"), "sRGB")
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    if alpha:
        nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
    if normal is not None:
        ntex = nt.nodes.new("ShaderNodeTexImage")
        ntex.image = process(normal, f"{part['name']}_normal", part["texture_max"], None, "Non-Color")
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    o.data.materials.clear()
    o.data.materials.append(mat)

# ---- export ---------------------------------------------------------------------------------------------------------
bpy.ops.object.select_all(action="DESELECT")
for o in list(objects.values()) + [rig]:
    o.select_set(True)
glb = os.path.join(out_dir, "lead.glb")
bpy.ops.export_scene.gltf(
    filepath=glb, export_format="GLB", use_selection=True, export_apply=False, export_yup=True,
    export_animations=False, export_morph=False, export_skins=True, export_def_bones=False,
    export_rest_position_armature=True, export_materials="EXPORT",
    # JPEG for every texture; the exporter keeps PNG for images whose alpha a material reads.
    export_image_format="JPEG", export_image_quality=recipe["jpeg_quality"],
    export_normals=True, export_tangents=False, export_texcoords=True, export_vertex_color="NONE",
    export_attributes=False, export_extras=False, export_cameras=False, export_lights=False,
    will_save_settings=False)

dg = bpy.context.evaluated_depsgraph_get()
lo = [1e9] * 3
hi = [-1e9] * 3
for o in objects.values():
    for v in o.evaluated_get(dg).to_mesh().vertices:
        p = o.matrix_world @ v.co
        lo = [min(a, b) for a, b in zip(lo, p)]
        hi = [max(a, b) for a, b in zip(hi, p)]
info = {
    "blender": bpy.app.version_string,
    "mpfb": recipe["mpfb_version"],
    "bones": [b.name for b in rig.data.bones],
    "bounds_blender_m": {"min": [round(x, 4) for x in lo], "max": [round(x, 4) for x in hi]},
    "materials": {p["name"]: p["surface"] for p in recipe["parts"]},
    "soles": {"part": recipe_all["budgets"]["footwear_part"], "limits": {k: v for k, v in limits.items() if k != "note"},
              "left": soles["l"], "right": soles["r"]},
}
json.dump(info, open(os.path.join(out_dir, "character.json"), "w"), indent=1)
print("BUILD OK", glb, flush=True)
