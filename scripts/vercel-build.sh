#!/bin/sh
# Vercel build (vercel.json "buildCommand" must stay under 256 characters, so the steps live here).
# Copies the site's static files into vercel-static, which Vercel's CDN serves; the functions serve the pages.
set -e
mkdir -p vercel-static
cp -r site/media site/images site/fonts site/js vercel-static/
cp site/styles.css site/styles-dark.css site/clock.css site/script.js vercel-static/
# The map library (search, dashboard, dishwashing maps): served by the CDN like the other static files, not by the function.
mkdir -p vercel-static/vendor && cp -r server/node_modules/leaflet/dist vercel-static/vendor/leaflet
# Smaller CSS and scripts (every site script, not only the API helper). If the minifier can't be fetched, the files
# are served as they are.
if npx -y esbuild@0.25.0 site/styles.css site/styles-dark.css site/clock.css site/script.js site/js/*.js --minify --outdir=.min; then
  cp .min/styles.css .min/styles-dark.css .min/clock.css .min/script.js vercel-static/
  cp .min/js/*.js vercel-static/js/
  # Each page carries the styles of its first view, so it shows without waiting for styles.css. In place, only on
  # Vercel's build machine. If this fails, the pages are served as they are written.
  if [ -n "$VERCEL" ]; then
    if node scripts/critical-css.mjs .min/styles.css site .min/pages; then
      cp .min/pages/*.html site/
    else
      echo "first-view styles skipped, pages served as they are"
    fi
  fi
else
  echo "minify skipped, files served as they are"
fi
# Admin app: minify its script and stylesheet in place (only on Vercel's build machine, never a working copy).
if [ -n "$VERCEL" ]; then
  if npx -y esbuild@0.25.0 admin-app/js/admin.js admin-app/admin.css --minify --outdir=.min/admin; then
    cp .min/admin/js/admin.js admin-app/js/admin.js
    cp .min/admin/admin.css admin-app/admin.css
  else
    echo "admin minify skipped"
  fi
fi
echo ok > vercel-static/build-ok.txt
