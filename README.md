# PageTurn — PDF Book Reader

A responsive, installable web app that reads local PDFs with a 3D animated page-turn effect.

## Run it

1. Make sure Node.js is installed.
2. In this folder run `npx serve .` (or use any static file server).
3. Open the local URL shown by the server in a modern browser.
4. Choose **Add a book** and select any PDF.

The app uses PDF.js to render pages and StPageFlip for the animated book. The original PDF and reading progress are stored in the browser's IndexedDB on the same device. No sign-in or server upload is required.

## Features

- Local PDF import (up to 250 MB in this starter build)
- Animated page turns, mouse/touch navigation and keyboard arrows
- Double-page desktop and portrait mobile book layout
- Page thumbnails, jump-to-page, zoom, bookmarks and focus mode
- Download original PDF
- Local bookshelf and reading progress
- Responsive design and basic PWA install support

## Notes

- The first load requires internet access for the PDF.js, StPageFlip and Google Fonts CDN assets. The core app shell is cached by the service worker after it has been loaded once over HTTP/HTTPS.
- PDFs stay in browser storage. Clearing browser site data can remove saved books; use Download to keep an external copy.
- Some encrypted, damaged, scanned, or unusually large PDFs may fail or take longer to render. OCR is not included.
- This is a web app/PWA starter, not a signed Android APK or iOS App Store package.
