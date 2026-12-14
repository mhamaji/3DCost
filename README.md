# 3DCost

A small, dependency-free web app for estimating the cost of 3D prints: filament plus electricity. It runs entirely in the browser and keeps everything in `localStorage`, with no server and no build step.

The interface is in Brazilian Portuguese and prices are in R$.

**Live app:** https://mhamaji.github.io/3DCost/

## Features

- **Filament library**: save each filament with its spool price and spool weight. The app works out the cost per gram.
- **Energy cost**: set your price per kWh and your printer's average power draw (W). The print time then adds an energy cost.
- **Multi-filament prints**: add one row per filament, each with the grams it uses.
- **Multiple plates**: split a model into plates, each with its own print time and filaments. The model's cost adds up every plate, and each plate shows its own subtotal. Estimates and backups made before plates existed open as a single plate.
- **Alternative filaments**: compare what a print would cost with a different filament on any row. Leave the grams blank to reuse the row's grams.
- **Scaling estimates**, set with the percentage slider:
  - *By print scale*: grams × scale³, since volume grows with the cube of the scale. This is a rough estimate, because wall thickness doesn't scale.
  - *By filament percentage*: a plain share of the grams (50% = half).
- **Saved estimates**: store models with their dimensions, print time and costs, then reopen or delete them later.
- **CSV backup**: export all data (energy settings, filaments, estimates) to a CSV that Excel can open, and import it again. Importing merges records by id and keeps everything else.
- **Syncs across tabs**: changes made in one tab show up in the others.

## How costs are calculated

```
filament cost = (spool price / spool weight) × grams used
energy cost   = (watts / 1000) × (minutes / 60) × kWh price
total         = Σ over plates (Σ filament costs + energy cost)
```

## Running locally

Open `index.html` in a browser, or serve the folder:

```sh
npx serve .
# or
python3 -m http.server
```

## Project structure

| File         | Purpose                                  |
| ------------ | ---------------------------------------- |
| `index.html` | Markup, styles and templates             |
| `app.js`     | Cost calculations, storage, CSV and UI   |

## Data storage

All data lives in the browser's `localStorage` under these keys:

- `3dcost.filaments`
- `3dcost.estimates`
- `3dcost.energy`

Clearing site data deletes it, so export a CSV backup now and then.

## License

[MIT](LICENSE)
