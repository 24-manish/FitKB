# FitKB

Browser-only tools that get photos and PDFs ready for online forms. Files are never uploaded.

- `npm run dev`: development site at http://localhost:4321
- `npm run build`, then `npm run preview`: production build
- `npm test`: browser tests. Needs Chrome and a running site (set `BASE` to test another address)
- `npm run check`: type check. Needs Node 20.19+ or 22.12+

Pages are in `src/pages`, page behaviour in `src/scripts`, shared logic in `src/lib`.
1 KB is counted as 1000 bytes, so results also pass forms that count 1024.
