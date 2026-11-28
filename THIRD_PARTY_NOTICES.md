# Third-Party Notices

Loavy Player can download and execute separately maintained command-line tools on demand. Those tools are not part of Loavy Player's proprietary source license. Their respective licenses continue to apply.

## SpotiFLAC

The Spotify-link downloader design was informed by the separately supplied SpotiFLAC project. Loavy Player does not include SpotiFLAC's provider credentials, streaming-service download endpoints, or decryption code.

MIT License

Copyright (c) 2026 afkarxyz

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## spotDL

Loavy Player downloads the pinned spotDL 4.5.0 Windows executable from the project's GitHub release only if its own Spotify reader can't read a link (fallback).

MIT License

Copyright (c) 2021 spotDL Developers

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Project: <https://github.com/spotDL/spotify-downloader>

## yt-dlp

Loavy Player downloads the official yt-dlp Windows executable on demand: the newest stable release, verified against the SHA2-256SUMS published with that release, or a pinned build when GitHub can't be reached. yt-dlp is released under The Unlicense.

Project and license: <https://github.com/yt-dlp/yt-dlp>

## FFmpeg

Loavy Player downloads a pinned FFmpeg 4.4 Windows executable on demand and invokes it as a separate process for audio conversion. The selected build reports that it is GPL version 3 licensed. FFmpeg remains a separate work and is not covered by Loavy Player's license.

FFmpeg license and compliance information: <https://ffmpeg.org/legal.html>

Pinned binary source: <https://github.com/eugeneware/ffmpeg-static/releases/tag/b4.4>
