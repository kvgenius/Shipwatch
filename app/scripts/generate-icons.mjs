// One-off icon generation from the repo's artwork. Run from app/: npm run icons
//
// The full logo (../assets/logo.png) is a wide mark with a wordmark, too fine to read at icon sizes, so the app and
// home-screen icons use the round lens instead (../assets/lens-icon.png, a 1024 px transparent circle cut from the artwork
// the owner supplied). Never export sizes by hand.
//
//   build/icon.png   1024 px  electron-builder makes the .ico/.icns from this (installer and app icon);
//                             server/scripts/generate-pwa-icons.mjs makes the home-screen icons from it
//   assets/icon.png   256 px  the window and taskbar icon while running
//   assets/logo.png   640 px wide  the full logo, shown in the header inside the app
//   ../assets/logo-hero.png   the full logo on a dark panel, for the README (its lettering is white, so it
//                             needs a dark background to be read on GitHub's light theme)

import sharp from 'sharp'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const SRC = here('../../assets/logo.png')
const LENS_ICON = here('../../assets/lens-icon.png')

mkdirSync(here('../build'), { recursive: true })
mkdirSync(here('../assets'), { recursive: true })
await sharp(LENS_ICON).resize(1024, 1024).toFile(here('../build/icon.png'))
await sharp(LENS_ICON).resize(256, 256).toFile(here('../assets/icon.png'))
// The header shows the logo 60 px tall on a wide window (about 100 px wide) and the whole window width when it is narrow
// (up to 720 px), so 640 px wide keeps it reasonably sharp both ways. The server's report header shows the same artwork
// (../assets/logo.png) at full size.
await sharp(SRC).resize({ width: 640 }).png({ compressionLevel: 9 }).toFile(here('../assets/logo.png'))
console.log('Icons generated.')

// The README hero: the whole logo, padded, on the dark colour of the report page.
const hero = await sharp(SRC)
  .resize({ width: 900 })
  .extend({ top: 48, bottom: 48, left: 64, right: 64, background: { r: 13, g: 17, b: 23, alpha: 1 } })
  .png()
  .toBuffer()
await sharp(hero).toFile(here('../../assets/logo-hero.png'))
