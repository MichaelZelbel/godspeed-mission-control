# YAML for Hermes profiles

This is the ISC-licensed `yaml` package, version 2.8.3, from
https://github.com/eemeli/yaml. It is bundled so the installers can read Hermes
profiles without an npm installation. The notebook record parser remains separate.

To reproduce the bundle, install `yaml@2.8.3` and `esbuild@0.25.12` in a temporary
directory, then run this command there and save stdout as `index.mjs`.

```sh
node_modules/.bin/esbuild node_modules/yaml/browser/dist/index.js --bundle --platform=node --format=esm --legal-comments=none
```
