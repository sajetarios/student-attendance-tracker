# Public login media cutover

Use a dedicated Cloudflare R2 Standard bucket with the custom domain media.attendigo.tech. Keep application DNS, authentication, service worker scope and Supabase unchanged. Never publish the repository, the public directory, or any school files. Upload only the following objects under media/ after running node scripts/assemble-login-media.cjs. Keep the original video bytes. Set video/mp4 for MP4, image/webp for previews and Cache-Control public, max-age=86400.

| Object | Bytes |
| --- | ---: |
| media/Attendigo-4K-Landscape.mp4 | 40433117 |
| media/Attendigo-4K-Portrait.mp4 | 48009111 |
| media/attendigo-preview-landscape.webp | 3726442 |
| media/attendigo-preview-portrait.webp | 4733630 |

Allow public reads only. Configure CORS before warming the cache. Do not include credentials. The public bucket contains no school or account data.

```json
[{"AllowedOrigins":["*"],"AllowedMethods":["GET","HEAD"],"AllowedHeaders":["Range"],"ExposeHeaders":["ETag","Accept-Ranges","Content-Range"],"MaxAgeSeconds":3600}]
```

Run node scripts/check-login-media.cjs after uploading. It compares the public response bytes to the local build and checks range playback. Validate on staging with /portal-login.html?testCinema=1 and a cold device, then reopen online and offline. The versioned login stylesheet contains both opening frames. On a cold visit the matching animated preview starts loading alongside the low-priority MP4. A complete cached MP4 skips both transfers. Verify the still with media requests blocked and check that the sign-in button works before playback. Regenerate each still from the corresponding assembled video with ffmpeg using the first frame, a 512-pixel long edge, Lanczos scaling and libwebp quality 52. Direct sign-in must work while downloads are blocked. Verify the existing optional cache, offline lease, pending attendance, and one-time sync after reconnect. Only promote after device checks and CI. Check Render for local media response bodies after release.

If media fails, allow sign-in without it. Repair R2 or revert the application release without clearing device storage. Reverting to the old version will return video bandwidth to Render.
