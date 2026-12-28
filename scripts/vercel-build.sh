#!/bin/sh
# Vercel build (vercel.json "buildCommand" must stay under 256 characters, so the steps live here).
# Copies the site's static files into vercel-static, which Vercel's CDN serves; the functions serve the pages.
set -e
mkdir -p vercel-static
cp -r site/media site/images site/fonts site/js vercel-static/
cp site/styles.css site/clock.css site/script.js vercel-static/
# Smaller CSS and API helper. If the minifier can't be fetched, the files are served as they are.
if npx -y esbuild@0.25.0 site/styles.css site/js/api.js --minify --outdir=.min; then
  cp .min/styles.css vercel-static/styles.css
  cp .min/js/api.js vercel-static/js/api.js
else
  echo "minify skipped, files served as they are"
fi
echo ok > vercel-static/build-ok.txt
