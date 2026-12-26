# pocket-museum

Your photos, on one spiral ramp around a round tower. Look up from the floor and you see all of them. Walk, and they pass one at a time.

[![Looking up a round tower with 117 paintings on a spiral ramp, then walking past them](demo/walk.webp)](https://saxena-a.github.io/pocket-museum/)

**[Try it, and hang your own photos](https://saxena-a.github.io/pocket-museum/)** (they stay on your computer).

One file, WebGL 2, no dependencies, no build step.

## Use it

Copy [`pocket-museum.js`](pocket-museum.js) next to your page, and put your images inside the element:

```html
<script type="module" src="pocket-museum.js"></script>

<pocket-museum>
  <img src="lisbon.jpg" alt="Lisbon, early" loading="lazy">
  <img src="kyoto.jpg" alt="Kyoto, in the rain" loading="lazy">
  <img src="venice.jpg" alt="Venice, at low tide" loading="lazy">
</pocket-museum>
```

Or load it from a CDN: `https://cdn.jsdelivr.net/gh/saxena-a/pocket-museum@1/pocket-museum.js`

The `alt` text is also the caption. Give the element any height you like (it starts at 600px). Images can be added, removed or replaced at any time.

`loading="lazy"` matters: the museum loads what it needs itself, so the browser shouldn't fetch every image on its own too.

## On each image

| | |
|---|---|
| `data-thumb` | A small copy (256px is enough) for the view from the floor. Worth it if you have many photos. |
| `data-full` | A bigger copy to show when you stand in front of it. Without it, `src` is used. |
| `data-wall` | The wall colour around this picture, when `tint` is on. Any CSS colour. |

Wrap an image in a link, `<a href="..."><img></a>`, and clicking the picture you face follows it.

Images from another site need [CORS headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS), because WebGL can't read them otherwise. The console tells you which ones failed.

## On the element

| | |
|---|---|
| `tint` | Paints the walls with the colours of the pictures that hang there. |
| `wheel` | Scrolling up and down walks the ramp, and the page takes over again at either end. Without it, only sideways scrolling walks. |
| `bare` | Hides the caption and the button, for when you make your own. |
| `aria-label` | What the collection is, for screen readers. |
| `label-walk`, `label-all` | The words on the button, in your language. |

```css
pocket-museum { height: 80vh; --wall: #17171a }
pocket-museum::part(button) { background: tomato }
pocket-museum::part(caption) { font-family: Georgia }
```

## From JavaScript

```js
const museum = document.querySelector('pocket-museum')

museum.go(12)                  // walk to a picture, by number or by <img>
museum.up()                    // down to the floor, to see them all
museum.hang((a, b) => a.alt.localeCompare(b.alt)) // rehang everything, by any order you can write
museum.hang(listOfImages)      // or give the exact order
museum.index                   // where you are, from 0
museum.images                  // the images, as they hang now
museum.walking                 // on the ramp, or on the floor

museum.addEventListener('look', e => e.detail) // { index, image }, index is -1 on the floor
museum.addEventListener('open', e => e.detail) // someone clicked the picture they face
```

`preventDefault()` on `open` stops a link from being followed.

## Without a mouse, or without motion

- Arrow keys walk, Page Up and Page Down jump a whole turn, Home and End go to the ends, Enter opens, Escape goes back to the floor.
- Screen readers hear a slider that says the caption and where you are.
- If someone asks for reduced motion, or WebGL isn't there, they get a plain wall with the same images.

## How it works

- Every picture is drawn small onto one texture, so the whole tower is one instanced draw call however many you hang. Sharp copies are loaded only for the pictures near you.
- The ramp isn't geometry. The wall is one cylinder, and a few lines of the fragment shader draw the ledge and its shadow from the angle and the height.
- Nothing inside a round room hides anything else, so there is no depth buffer. It draws back to front and stops there.
- To know what you clicked, it follows a line from your eye to the cylinder. That's a quadratic, solved once.
- On the ramp it stops drawing when nothing moves.

It's tested with up to 300 pictures. Above 256 the small copies get smaller, so it stays one texture.

## Run it here

```
npm start     # then open http://localhost:8123
npm install && npm test   # needs Chrome
```

## Credits

Made by [Aryan Saxena](https://aryansaxena.fyi), first for the photographs on his own website, and built with [Claude](https://claude.com).

The code is [MIT](LICENSE). The pictures in `demo/art` are public domain (CC0) works from [The Metropolitan Museum of Art's Open Access collection](https://www.metmuseum.org/about-the-met/policies-and-documents/open-access).
