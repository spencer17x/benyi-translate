# Changelog

## [0.1.3](https://github.com/spencer17x/benyi-translate/compare/v0.1.2...v0.1.3) (2026-12-10)


### Bug Fixes

* **content:** fix translation lifecycle bugs and refactor content pipeline ([e83f125](https://github.com/spencer17x/benyi-translate/commit/e83f125e71d59ac2107a3ddf8619d2c1f7f0af92))
* **content:** keep dynamic content during preparation and translate nested items ([761584a](https://github.com/spencer17x/benyi-translate/commit/761584aca1d38014fcd972d1137a2f03f0f4c767))
* **content:** keep selection translator alive across requests ([b201d75](https://github.com/spencer17x/benyi-translate/commit/b201d750b0a1efaebb1bae58368d52ad49ec9f8c))
* **content:** keep translations on anchor jumps and after bfcache restore ([d1e7f3f](https://github.com/spencer17x/benyi-translate/commit/d1e7f3ff4d342b78b7fcb695d691180ef1a3011e))
* **content:** scope task failures and stop redundant model preparation ([96d3704](https://github.com/spencer17x/benyi-translate/commit/96d3704c4551fc36eb5b0cb7ad78024d45dff126))
* **content:** serialize page inference and polish colors, panel sync and selection ([3fe9278](https://github.com/spencer17x/benyi-translate/commit/3fe927820f050d2552c1bc0842a42e84fe1118f1))
* **content:** time out hung segments, recover lost translators and retry failures ([95593a1](https://github.com/spencer17x/benyi-translate/commit/95593a120088ab2a6af58ab4a779eb7610028c02))
* **content:** unblock resumed translation and stabilize list item hashes ([5d69439](https://github.com/spencer17x/benyi-translate/commit/5d69439d9e94c3e363c5fcf3104aee6c58badb31))
* **sidepanel:** send task controls with full task identity ([60c5301](https://github.com/spencer17x/benyi-translate/commit/60c53013c28b482ec4d565b77bb73a1dece3aff3))

## [0.1.2](https://github.com/spencer17x/benyi-translate/compare/v0.1.1...v0.1.2) (2026-07-27)


### Bug Fixes

* **ci:** restore green checks ([b34d8a5](https://github.com/spencer17x/benyi-translate/commit/b34d8a58bbd492ed57f7c4672eb209dd5572e152))
* **release:** stabilize generated manifest formatting ([a567567](https://github.com/spencer17x/benyi-translate/commit/a567567da3b9db74ea4904c4c507ae464201715a))

## [0.1.1](https://github.com/spencer17x/benyi-translate/compare/benyi-translate-v0.1.0...benyi-translate-v0.1.1) (2026-07-26)


### Bug Fixes

* **ci:** restore green checks ([b34d8a5](https://github.com/spencer17x/benyi-translate/commit/b34d8a58bbd492ed57f7c4672eb209dd5572e152))

## [0.1.0](https://github.com/spencer17x/benyi-translate/releases/tag/v0.1.0) (2026-07-14)

### Features

- 使用 Chrome 本地语言能力完成英语网页到简体中文的翻译。
- 支持原文、双语和仅译文显示，以及暂停、取消、重新翻译和撤销。
- 支持 X 帖子正文识别和按需页面注入。
- 支持 `Ctrl+Shift+Y`；macOS 使用 `Command+Shift+Y`。
- 提供正式扩展图标、窄屏 Side Panel 和深色模式。

### Privacy

- 网页正文和译文仅在用户设备上处理，不上传到远程翻译服务。
