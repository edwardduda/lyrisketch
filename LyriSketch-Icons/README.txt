LyriSketch

Xcode
Use the two PNGs in AppIcon.appiconset with the iOS Single Size option.
Drag Light into Any Appearance and Dark into Dark. Both include the chosen backgrounds.
Alternatively, import the included AppIcon.appiconset into an asset catalog without an existing set of the same name. Select AppIcon as the target's app icon set.

Website
Copy the contents of web to your public root. Use Logo for a square background or Mark for a transparent background. Light and Dark refer to the intended page theme.
Add these tags to the page head, adjusting paths for subdirectories if needed.

<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">

The SVG favicon follows the device color scheme in supporting browsers. The ICO and touch icon use the light design. Separate PNG favicons for either theme are also included.
