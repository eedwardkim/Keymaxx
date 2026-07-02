# Roman Road

A Chrome extension that tracks your typing patterns on Google Docs and helps you improve with targeted drills.

## Development

```bash
# Install dependencies
npm install

# Build the extension
npm run build

# Development mode (with hot reload)
npm run dev
```

## Loading the Extension

1. Run `npm run build`
2. Open Chrome and go to `chrome://extensions/`
3. Enable "Developer mode" (top right)
4. Click "Load unpacked"
5. Select the `dist` folder

## Features

- **Live Stats**: Real-time typing metrics while using Google Docs
- **Charts**: WPM trends and keyboard heatmap
- **Bigrams**: Analysis of your slowest letter combinations
- **Drills**: Targeted practice to improve weak areas

## Privacy

- Only captures typing on Google Docs
- Password fields are explicitly skipped
- All data stored locally in your browser
- No data sent to external servers (except AI summaries)

## How Tracking Works

- A typing session starts after ~5 seconds of continuous typing on Google Docs
  (gaps over 3 seconds reset the warm-up) and ends after 5 seconds of inactivity.
- Sessions shorter than 20 keystrokes or 5 words are discarded.
- Completed sessions (WPM, accuracy, corrections, slowest bigrams) are saved to
  `chrome.storage.local`; the popup reads them from there.

> Note: always load the extension from a `npm run build` output. The `npm run dev`
> output only works while the Vite dev server is running.
