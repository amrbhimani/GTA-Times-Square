# GTA Times Square

An open-world driving and shooting game set in Times Square, New York, that runs in the browser. It is built with [three.js](https://threejs.org/).

![Driving down 42nd Street](screenshots/driving.jpg)
![Times Square at night](screenshots/times-square-night.jpg)
![42nd Street at sunset](screenshots/42nd-street-sunset.jpg)

## Run it

You need [Node.js](https://nodejs.org/) 22.12 or later and [pnpm](https://pnpm.io/).

```bash
git clone https://github.com/pattssun/GTA-Times-Square.git
cd GTA-Times-Square
pnpm install
pnpm dev
```

Open the address that `pnpm dev` prints, usually http://localhost:5173, and click **Enter Times Square**. The first load takes a few seconds.

## Browser models and geometry

`pnpm build` runs [meshoptimizer](https://github.com/zeux/meshoptimizer) on the character GLBs in
`dist`. It packs the models listed in the character manifest and the lead, preserving triangle
order, geometry, skinning and textures. The crowd's position data stays unpacked because it
compresses better with HTTP gzip that way. The build also packs the binary meshes listed
in the vehicle index and checks that decoding restores every original byte, including all
detail levels. Deploy the built vehicle JSON and binary together. Development uses the
original files in `public`.

Run `pnpm preview` after building to see the packed models. Append
`?show=characters&pose=aim` to the preview URL for a small animated lineup.

With Chrome installed, run `node tools/meshopt/bench.mjs` after building to compare the
original and built GLBs. It alternates three loads of each set in one headless tab and reports
file sizes and median local fetch and parse times. It excludes HTTP compression, GPU upload
and city startup. Servers that gzip GLBs can see much smaller transfer savings.

In the browser, rectangular building surfaces use compact normals and texture coordinates
where the values fit exactly. The skyline uses spatial batches so each camera can skip
offscreen geometry. Distant buildings follow angled street edges through the detail transition.
Use `?show=buildings` or `?show=backdrop&level=city` for isolated views. Add `&stream=0`
to compare against full-float buildings and the original single skyline batch.
Run `node --test tools/test/world_geometry.test.mjs` for the taxi round trip, surface
checks and a 24-view Midtown culling comparison. The comparison counts submitted boxes
and batches, without measuring GPU time.

## Graphics

Both versions start on High. For the sharpest browser image, open the game with `?q=ultra`. On a high-density display this starts at native resolution with four sun shadow cascades and a sharper wet-road mirror. The automatic resolution controller can lower resolution under load. To pin the output, use `?q=ultra&pr=2` on a 2× display.

For the desktop version with the [Godot data built](godot/PORT.md), run `godot --path godot -- --graphics ultra` from the project directory or choose **Ultra** in the pause menu. Ultra adds indirect lighting and renders at native resolution with the resolution slider at 100%. High uses a pixel budget suited to the M2 Pro. You can set a frame rate limit of 30, 60, 120 or Off. The default is 60.

## Controls

| Key | On foot | In a car |
|---|---|---|
| W A S D | Walk | Accelerate, brake and reverse, steer |
| Shift | Sprint (hold) | |
| Space | Jump | Handbrake |
| F | Get in a car | Get out |
| Mouse | Look, left click to fire, right click to aim | Look around |
| R | Reload | |
| Q (hold) | Weapon wheel | |
| 1–8 | Fists, knife, pistol, rocket launcher, shotgun, rifle, sniper, grenades | |
| V | First or third person | |
| T / Y | Next time of day / rain on or off | |
| Esc | Pause menu, with the map, settings and full controls list | |

## Play with your phone

You can use your phone as the controller: tilt it to steer.

1. Connect your phone to the same Wi-Fi network as your computer.
2. In the game, press **K** to show a QR code.
3. Scan the code with your phone's camera.
4. Your phone warns that the connection is not private, because the game makes its own certificate. Accept the warning to continue.

## Credits and licence

The code is released under the [MIT licence](LICENSE). The MIT licence does not cover the assets. Each asset keeps its own licence, listed in [CREDITS.md](CREDITS.md). The title artwork and Port Authority textures are not licensed for reuse.

Some code comments mention build tools and asset sources that are not part of this repository.

This is a fan project. It is not affiliated with or endorsed by Rockstar Games or Take-Two Interactive. Grand Theft Auto is their trademark.
