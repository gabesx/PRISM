# Fonts used by the PDF export

Noto Sans (Regular, Bold, Italic), used only as a fallback for characters the built-in PDF fonts (Helvetica, Symbol, Zapf
Dingbats) cannot draw: Latin Extended, Cyrillic, Greek and similar. Characters in none of the fonts (CJK, emoji) are still
written as `«U+XXXX»` with a warning.

- Source: https://github.com/notofonts/notofonts.github.io (`fonts/NotoSans/hinted/ttf/`)
- Copyright: 2022 The Noto Project Authors (https://github.com/notofonts/latin-greek-cyrillic)
- License: SIL Open Font License 1.1 (`OFL.txt`, the same folder). The fonts are bundled unmodified.
- Embedded in a PDF as subsets (only the glyphs used).

SHA-256:

```
478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823  NotoSans-Regular.ttf
1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913  NotoSans-Bold.ttf
467e3f89eeca4108bb8710a2b9e0cf2281ac56d5b0609211a83776d0505eecb5  NotoSans-Italic.ttf
```
