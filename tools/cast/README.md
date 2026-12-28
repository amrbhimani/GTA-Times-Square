# The street crowd

`tools/cast` builds the pedestrians and police officers of the browser game: MakeHuman bodies, dressed, each reduced to
one texture atlas and two meshes, so that one person costs one draw call.

```
tools/lead/cache (pinned by tools/lead/lock.json)  +  recipe.json
  └─ build_cast.py (Blender 5.3, MPFB 2.0.18) ──► build/<id>.glb (git-ignored)
       └─ build.mjs checks the budgets ──► public/assets/characters/cast/<id>.glb + manifest.json
            └─ src/characters/cast.js loads them; src/characters/npc_anim.js moves them
```

| Command | What it does |
|---|---|
| `pnpm lead:fetch` | Downloads and unpacks the pinned MakeHuman assets (shared with the lead). |
| `pnpm cast:build` | Builds everybody and writes the manifest. Nothing is copied to `public/` unless every person is within the budgets. |
| `pnpm cast:build --only m01,f02` | Rebuilds some people and keeps the rest. |
| `pnpm cast:build --manifest` | Checks the people already built and writes the manifest again. |

## What a person is

- `near` (about 8,000 triangles, drawn within 14 m) and `mid` (2,300, to 46 m). Beyond that `src/characters/crowd.js`
  draws baked poses made from `mid` in the flat colours of its `COLOR_0`.
- A 1024 px albedo with hair cut-outs in its alpha, and a 512 px normal map. Occlusion is baked into the albedo.
- Skinned to the game's 22 body bones (`src/characters/rig.js`), in the game's rest pose. The person's own joint positions
  are in the file's `extras.rest`.
- `_ZONE` says what each vertex belongs to (skin, top, bottom, hair, shoes, hat, eyes, what is under the jacket). Garments
  marked `dye` in the recipe are baked neutral grey, and `cast.js` multiplies in each pedestrian's own colours, so 56
  different pedestrians share 24 textures.

## Adding somebody

Add an entry to `people` in `recipe.json`, run `pnpm cast:build --only <id>`, then `pnpm test`. `role: "police"` keeps a
person out of the crowd and puts them in uniform. A garment with a printed logo needs a `patch` in `assets`: this game
shows no brands but its own.
