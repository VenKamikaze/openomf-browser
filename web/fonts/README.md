# Fonts of the page

Both are under the SIL Open Font License 1.1 (the `OFL-*.txt` files here), from
[google/fonts](https://github.com/google/fonts) (`ofl/bigshouldersdisplay`, `ofl/chakrapetch`), 15 Dec 2026.

- `big-shoulders-display.woff2`: Big Shoulders Display, the variable font limited to weights 600-900. The wordmark,
  the start button, room codes and the ping.
- `chakra-petch-{regular,semibold,bold}.woff2`: Chakra Petch. Everything else.

Cut to Latin-1 and common punctuation, made with fontTools 4.69 (`pip install fonttools brotli`):

```sh
U="U+0020-007E,U+00A0-00FF,U+2010-2027,U+2030-203A,U+20AC,U+2190-2193,U+2212"
F="kern,liga,tnum,lnum"
fonttools varLib.instancer "BigShouldersDisplay[wght].ttf" wght=600:900 -o bsd.ttf
pyftsubset bsd.ttf --unicodes="$U" --layout-features="$F" --flavor=woff2 --output-file=big-shoulders-display.woff2
for w in Regular SemiBold Bold; do
  pyftsubset ChakraPetch-$w.ttf --unicodes="$U" --layout-features="$F" --flavor=woff2 \
    --output-file=chakra-petch-$(echo $w | tr A-Z a-z).woff2
done
```
