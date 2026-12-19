# Photo cookie cutter maker

Turn a portrait photo into a 3D-printable cookie cutter: an outline cutter with lower ridges that
press the hairline, eyes, eyebrows, nose and mouth into the dough. Saves a 3MF for Bambu Studio
or any other slicer.

**Use it:** https://duanntopology.github.io/photo-cookie-cutter-maker/

Drop in a photo, choose a file, or take one with the computer's webcam or the phone's camera.
Everything runs in your browser. The photo is never uploaded.

## What you can adjust

Add a photo and save: that is all it needs. Every setting sits in a fold-away section with a one-line summary.

- Size, cutter depth, cookie thickness, feature depth (how deep the face lines press in), line width, with a live side view
- Thresholds for the outline and the hair, plus outline smoothing
- Each face detail on or off, eye, nose (nostril wings, nostrils only, bridge, base line) and mouth styles, feature size
- Glasses: found automatically from the frame lines around the eyes (threshold), or forced on or off; size
- "Trace from photo": a threshold that adds dark detail from the photo itself (glasses, beard edges)
- Mirror for stamping, push-out holes, file name recessed 0.6 mm into the back, wall, edge, plate and rim thickness

## Printing

Plate down, cutting edge up, no supports. 0.4 mm nozzle, 0.2 mm layers, 2 walls.

| Part | Height (defaults) | Notes |
|---|---|---|
| Back plate | 0 to 1.6 mm | cookie outline + wall + 4 mm grip rim, optional 7 mm push-out holes |
| Cutting wall | to 15.6 mm | inner face = cookie outline; 1.6 mm thick, last 3 mm is 0.8 mm |
| Face lines | to 12.1 mm | stop (dough - imprint) = 3.5 mm below the cutting edge, 1 mm wide |

The defaults have not been tested in dough yet.

## Run it locally

    python3 serve.py        # http://localhost:8108

On a Mac you can double-click `Start cookie cutter maker.command` instead. Opening `app/index.html`
straight from disk does not work: browsers block script modules and model files from file://.

`app/` is the whole tool as static files (36 MB, of which 20 MB are the face models), so any static
web host can serve it.

## How it works

- `app/js/detect.js` - MediaPipe face landmarks + hair/skin segmentation, cropped around the face
- `app/js/contour.js` - blur + marching squares (threshold -> outlines)
- `app/js/cutter.js` - 2D shapes in mm and the printable solid (Manifold)
- `app/js/threemf.js` - 3MF writer
- `app/js/view3d.js` - three.js preview
- `app/js/main.js`, `app/index.html`, `app/style.css` - page and controls

## Third-party parts

- `app/vendor/mediapipe` - MediaPipe Tasks Vision 1.5.0, Apache-2.0
- `app/vendor/manifold` - manifold-3d 4.0.0, Apache-2.0
- `app/vendor/three` - three.js 0.187.0, MIT
- `app/models` - `face_landmarker.task` and `selfie_multiclass_256x256.tflite` from Google MediaPipe, Apache-2.0
- `app/samples/astronaut.png` - NASA portrait of astronaut Eileen Collins, public domain
