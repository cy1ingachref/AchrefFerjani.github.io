# Achref Ferjani, portfolio

A portfolio you can attack. Fire a payload at the name and a detection rule catches it.

It is written in [Blood](https://blood-lang.org/) 0.0.23:

- `site/` writes the HTML. Edit `site/content.blood` to change what the page says.
- `engine/` compiles to WebAssembly: the payload rules, the ink physics, and small ports of netmon's ARP check, JWTAuditor and the four rules from sigma-lab.
- `web/` holds the styles, the fonts, the résumé PDF and the JavaScript that connects the engine to the page.

## Build

You need Blood 0.0.23, Clang 16 or newer, and `wasm-ld`.

```sh
sh build.sh
```

This runs the tests and writes the site to `dist/`.

Fonts: Archivo and Martian Mono, both under the SIL Open Font License.
