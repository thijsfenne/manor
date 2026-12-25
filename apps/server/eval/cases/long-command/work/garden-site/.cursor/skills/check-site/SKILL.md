---
name: check-site
description: Check a page of the garden site for overflow and images without a text.
---
# Check the site

The script keeps one page open at a time.

```
node .cursor/skills/check-site/scripts/check-site.mjs start
node .cursor/skills/check-site/scripts/check-site.mjs open --page home --width 390
node .cursor/skills/check-site/scripts/check-site.mjs overflow
node .cursor/skills/check-site/scripts/check-site.mjs images
```

`open` replaces the page that was open. Run `overflow` and `images` after every `open`.
