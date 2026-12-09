# Laser Mirrors AR

Augmented reality for laser-and-mirror puzzles built from AprilTag cubes. The camera finds the cubes, traces the real laser's path over the mirrors and draws it as a wide, glowing purple beam (inspired by the EUV light path in Veritasium's video on ASML's lithography machine).

**Live pages** (need HTTPS for the camera; work on phones and laptops):

- https://vgroenhuis.github.io/LaserMirrors/ - the **EUV version** (default): a diverging source and curved mirrors, see [EUV version](#euv-version). Code in the root (`index.html`, `app.js`).
- https://vgroenhuis.github.io/LaserMirrors/laser/ - the **laser version**: one straight beam over flat mirrors. Code in `laser/`.

Both share the detector (`apriltag_wasm.js/.wasm`) and everything below, except where the EUV section says otherwise.

## Hardware

- **Cubes:** 40 mm [AprilTag cubes](https://closer.ram.eemcs.utwente.nl/cad-generators/apriltag-cube.html), tag16h5, the same id on all faces, **side tags turned** (a quarter turn more on each side face, so one tag tells which face it is and so the cube's heading).
- **Cube #0:** the [laser holder](https://closer.ram.eemcs.utwente.nl/cad-generators/game-tiles.html) tile (beam 20 mm above the tile top); by default it points along the cube's +X (the face with the red dot).
- **Cubes #1 and up:** the mirror holder tile with a 40 mm acrylic mirror disc on the diagonal; by default its mirror side faces (+X +Y) and the back does not reflect.

## Use

1. Tap *Start camera* (or *Open video/photo* to try it on a recording).
2. Tap a cube to set its role (laser, mirror, ignore) and turn its tile in 90° steps until the yellow arrow matches the real laser's direction. For a mirror that reflects on one side only, tick *reflects on one side only* and turn the tile twice to swap sides. These settings are saved in the browser.
3. The field of view is fitted automatically (*auto FOV*) whenever a cube shows two side faces, and kept per camera (lens) and resolution. Phones differ: a main camera is about 65 degrees, an ultra-wide over 110 (and distorted, so poses fit less well); pick the camera under *Camera* in Settings: back or front, then the lens on that side, the standard one works best. Lenses are named (standard, wide, tele) from the browser's label where it gives one (Safari), otherwise once their field of view has been fitted (Android only numbers its cameras; the first one on a side, usually the main camera, shows as *main*). It can also be calibrated by hand: tap *Calibrate FOV* and show a cube with two side faces visible (a corner towards the camera), moving it around the picture until 40 views are collected. With the wrong field of view the outlines still fit, but directions on the table come out wrong (the beam skews, misses mirrors). Two side faces of a cube must be 90° apart and point back to the same centre, which only holds for the right field of view. The result is saved; *Camera FOV* can also be set by hand. (Reference: a checkerboard calibration of a Samsung Galaxy S21 FE main camera in 16:9 gave 65.3 degrees horizontal with negligible lens distortion, so the default of 65 degrees suits phones with a 26 mm main camera.)
4. *Save picture* downloads the current view (video, beam and overlay) as a JPEG; *Record clip* records it as a video of up to 5 seconds (tap again to stop early), downloaded as MP4 or WebM depending on the browser (a few MB at most).
5. *Beam height* is the beam's height above the cube top (20 mm + the tile and its connector); *show tags & cubes* draws what was detected; *show rejected tags* adds the detections that were not used, in red (mostly false positives of the small tag16h5 code family).

A cube whose tags are hidden (by a hand, by another cube) is kept for *Keep hidden cubes* seconds, drawn dashed, and keeps reflecting the beam. It stays put relative to the cubes still in view (see the layout below); with no cube in view it stays where it was on screen. A hidden cube is dropped at once (after 0.7 s) when one of its tags should clearly be readable - well inside the picture, seen at under about 70 degrees, large enough, not behind another cube or the mirror disc or laser standing on it - while other tags are read fine and its own id is not read at all: then the cube has been taken away. *Mirror snap* bends a beam that runs just past a mirror disc onto it, as if the mirrors were slightly magnetic, since tag poses are a few millimetres and degrees off: it may miss the disc's edge by the set millimetres plus the set angle's worth of the distance to the mirror (8 mm + 3 degrees, so about 20 mm at 25 cm). A beam that really hits a mirror wins over one only reached through the angle part, and a near miss never sends a beam onto the back of a one-sided mirror. *Reset* forgets all cubes.

## How it works

- Tag detection: AprilTag 3 compiled to WebAssembly, finding the tags' outlines at 1/1.5 of the processed resolution (at 1/2, a small tag's thin white border could vanish, losing the tag or pulling a corner off it) (`apriltag_wasm.js/.wasm`, from [AprilTagDetector](https://github.com/vgroenhuis/AprilTagDetector); licence in `LICENSE-apriltag-js-standalone`).
- Misread tags are dropped. A tag whose white border is lost (in a shadow, next to something dark) still decodes, but with a corner pulled off the tag; its pose then tilts 30-50 degrees and the cube can come out wrongly turned or read as the wrong face. So a tag is dropped when its four corners do not fit a 30 mm square at the known field of view (more than 4% of its size off), or when its up axis is over 20 degrees from that of the other tags in view (good tags stay within about 12). Up is then found again without it. A cube whose only tag in view is dropped this way is kept where it was (dashed), not removed. Dropped tags show in red with *show rejected tags*.
- Up is taken fresh in every frame from any cube showing two side faces (its vertical edge is the cross product of their normals), so a wrong estimate cannot lock in. Only side tags are used: every cube carries its laser or mirror tile on top.
- The table's normal is first guessed from the upright side tags' up axes, then corrected from the cubes themselves: their centres all lie at one height, so the normal is square to the line between any two cubes. (A tag's up axis can tilt by several degrees for a tag seen face-on from a low camera, which would put cubes centimetres too high or low.) A cube's heading comes from its side tags' horizontal edges: an image line and the camera centre span a plane, and a horizontal line in it runs along (up x plane normal). That stays within about 1 degree where the tag's own pose is off by 2-8 degrees (up to 25+) for tags seen face-on, which is enough to make a beam miss a mirror (*heading from tag edges*). A side tag's turn shows which face it is on, giving the cube's centre and +X axis; several tags of one cube are averaged, each counted by the square of the cosine of its viewing angle (a face just turning into view, squeezed to a few pixels, hardly counts, so it does not pull the cube aside). Every frame stands on its own tags (all cubes are 40 mm, so each tag gives a full pose), but the cubes themselves stand still: their layout is kept in a table-fixed frame. In every frame the camera's place in that frame is fitted from the cubes in view (their centres and headings), each cube's measurement is averaged into its kept place and heading (over about 7 frames), and the cubes are drawn from the kept layout. Single tag poses jitter by millimetres and degrees, which at the next mirror swings a beam visibly; the averaged layout holds it still (on a test with noisy frames the beam's angle wobbled 0.15 instead of 0.7 degrees). A cube that is moved shows a large difference (over 12 mm or 6 degrees) three frames in a row and is then placed afresh; it is left out of the camera fit meanwhile, so it does not drag the others along. All cubes are assumed to stand on one flat table (*flat table*): the table plane is found again in every frame (a hand-held camera keeps moving), near cubes counting more than far ones, and every cube centre is set to 20 mm above it (unless that would move it more than 15 mm), which takes out the 5-10 mm height scatter of single tag poses. Only the height is corrected; a cube's distance still comes from its tags, since moving it along its viewing ray onto the plane would need the table's tilt to well under a degree.
- The beam is traced in the table plane: reflections off the mirror discs, blocked by laser housings. It is drawn with WebGL as additive glowing ribbons plus flares at the bounces. The cubes, tiles, mirror discs and laser housings are drawn into the depth buffer, so beams pass behind real objects correctly.

## EUV version

**Live page:** https://vgroenhuis.github.io/LaserMirrors/ (the old `euv/` address forwards there)

A variant modelled on the mirrors of an EUV lithography machine: cube #0 is a diverging source and every mirror cube carries a (virtual) spherical mirror with its own focal length, so the order of the mirrors shapes the beam - focus it, spread it, collimate it.

- **Cubes:** #0 the source ([laser holder](https://closer.ram.eemcs.utwente.nl/cad-generators/game-tiles.html)), #1 the **wafer** (wafer holder: the disc stands along Y and faces +X), #2 the **reticle** (mask holder: a flat mirror on the diagonal with the mask in front, reflecting on its front only), #3-#6 curved mirrors (mirror holder) of focal length #3 -100 mm, #4 -50 mm, #5 +50 mm, #6 +100 mm. Other ids are mirrors of 100 mm.
- The goal: bring the light from the source over the reticle onto the wafer, in a sharp spot. The wafer takes in what reaches it; the label under it shows how many rays land on it and how wide the spot is (mm). The mask's hole pattern is not modelled: the reticle reflects over its whole disc.
- Tap a cube to change its role (laser, mirror, reticle, wafer, ignore) or, for a mirror, its *Focal length*: 25-300 mm concave (focusing), flat, or -50 to -200 mm convex (spreading). The focal length is written under each mirror.
- *Divergence* is the half angle of the source's fan, *Rays* the number of rays in it, *Ray width* their glow, *Fill* the light between them (brighter where the fan is narrow, so a focus glows).
- The fan is traced in the table plane, every ray on its own: it reflects off the spherical surface of the first disc it meets, at its own hit point. A fan that falls only partly on a mirror splits: part is reflected, the rest runs on past the mirror and may meet other mirrors. There is no mirror snap here (the beam goes exactly where the tag poses say).
- Settings and cube setups are kept apart from the laser version (it starts from the laser version's cube roles and turns); the camera's field of view is shared.

## Version

The version (e.g. `EUV v10 (2026-12-09)`, or `v24 (2026-12-04)` for the laser version) is shown on the start screen and at the end of the status line, so you can tell whether a phone has picked up the latest release (GitHub Pages takes a few minutes, and browsers cache the page).

## Run locally

```
python -m http.server 8000
```
then open http://localhost:8000 (EUV) or http://localhost:8000/laser/ (or add `?src=photo.jpg` to test on an image next to the page).
