# Photo cookie cutter maker

Turn a photo of a person or a pet, or a word, into a 3D-printable cookie cutter: an outline cutter
with lower ridges that press the hairline, eyes, eyebrows, nose and mouth (or the letters) into the
dough. Saves a 3MF for Bambu Studio or any other slicer.

**Use it:** https://duanntopology.github.io/photo-cookie-cutter-maker/

Drop in a photo, choose a file, or take one with the computer's webcam or the phone's camera.
Everything runs in your browser. The photo is never uploaded.

## Pets

A photo with no human face in it is treated as a pet (dog, cat, rabbit, bird, guinea pig; a
Person / Pet switch sits above the settings). The outline is found automatically. Then tap the
photo three times: one eye, the other eye, the nose or beak. Buttons skip an eye or the nose for
a pet seen from the side. The cutter is the head with its ears; "Whole pet, not just the head" in
Photo keeps the body. Dots can be dragged afterwards, and "Start again" clears them. If the
outline is around the wrong thing, tap the pet itself and it is found again from that point.

The pet outline model (30 MB) is fetched from Google's MediaPipe model store the first time a pet
photo is used. The photo itself still never leaves the browser.

## Words

Pick **Word** in the Person / Pet / Word switch to make a cookie of a name or a word. The cookie
follows the letters (or is a rounded box or an oval) and the letters are pressed into it.

- **Typed words:** type in the box, Return starts a new line (up to 8). "Lettering and spacing" has
  five styles of lettering, how the lines line up, **line spacing** and **letter spacing**, letter
  weight, and whether the letters are pressed in solid, as outlines, or not at all.
- **The picture:** set "Make the word from" to "The picture", then add a picture of the word with
  Choose photo or Take photo: a logo, a drawing or handwriting. The writing is picked out by how
  much darker (or lighter) it is than the paper; "Ink threshold" tunes it. Dark areas that run off
  the edge of the picture (a table edge, a shadow) are left out. A PNG with a see-through
  background is used as it is.
- **Outline** has the cookie shape and the space left around the letters. Letters and lines that
  stand apart are joined into one cookie automatically.
- `?word=Hello` on the address opens straight on that word.

The lettering fonts (Fredoka, Pacifico, Archivo Black, Alfa Slab One, Caveat) are fetched from
Google Fonts; offline, a font on the device is used instead.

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
- `app/js/pet.js` - pets: MediaPipe interactive segmenter for the outline, tapped dots for eyes and nose, head crop
- `app/js/word.js` - words: typed text drawn with a web font, or writing picked out of a picture, as outlines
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
- Pet outline model `interactive_segmentation.task` (MediaPipe Magic Touch v2, Apache-2.0), loaded at run time from
  `storage.googleapis.com/mediapipe-models`; a copy at `app/models/interactive_segmentation.task` is used instead if present
- Lettering fonts for words, loaded at run time from Google Fonts: Fredoka, Pacifico, Archivo Black, Alfa Slab One, Caveat
  (all SIL Open Font License 1.1)
- `app/samples/ginsburg.jpg` - the photo the app opens with: Ruth Bader Ginsburg, 2016 portrait by Steve Petteway, Supreme Court of the
  United States, public domain (from Wikimedia Commons, resized)
- `app/samples/astronaut.png` - NASA portrait of astronaut Eileen Collins, public domain (earlier sample, no longer loaded)
