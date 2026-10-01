# Third-Party Runtime Notices

Brain Press bundles the following third-party Windows x64 runtimes. Keep their original notices and documentation intact in the application resources. This file supplements those upstream files; it does not replace them.

| Component | Version | Upstream license | Preserved notice in build runtime | Source/release |
| --- | --- | --- | --- | --- |
| PHP | 8.4.26 NTS | PHP License 3.01 / Modified BSD | `runtime/php/license.txt`, `runtime/php/readme-redist-bins.txt`, and notices under `runtime/php/ext/` | [PHP Windows releases](https://windows.php.net/downloads/releases/) |
| PHP | 8.1.34 NTS | PHP License 3.01 / Modified BSD | `runtime/php-8.1/license.txt`, `runtime/php-8.1/readme-redist-bins.txt`, and notices under `runtime/php-8.1/ext/` | [PHP Windows releases](https://windows.php.net/downloads/releases/) |
| PHP | 8.2.34 NTS | PHP License 3.01 / Modified BSD | `runtime/php-8.2/license.txt`, `runtime/php-8.2/readme-redist-bins.txt`, and notices under `runtime/php-8.2/ext/` | [PHP Windows releases](https://windows.php.net/downloads/releases/) |
| PHP | 8.3.35 NTS | PHP License 3.01 / Modified BSD | `runtime/php-8.3/license.txt`, `runtime/php-8.3/readme-redist-bins.txt`, and notices under `runtime/php-8.3/ext/` | [PHP Windows releases](https://windows.php.net/downloads/releases/) |
| MariaDB Server | 11.8.9 | GPL-2.0 | `runtime/mariadb/COPYING`, `runtime/mariadb/THIRDPARTY`, `runtime/mariadb/CREDITS`, and packaged documentation | [MariaDB 11.8.9 source](https://archive.mariadb.org/mariadb-11.8.9/source/) |
| MinGit / Git for Windows | 2.55.0.windows.5 | GPL-2.0 for Git plus component-specific licenses | `runtime/git/LICENSE.txt`, MinGit's complete runtime tree, and its bundled documentation | [Git for Windows v2.55.0.windows.5](https://github.com/git-for-windows/git/tree/v2.55.0.windows.5) |
| WordPress core | 7.1.2 (build manifest pinned) | GPL-2.0-or-later | `runtime/wordpress/<version>/license.txt` | [WordPress 7.1.2 source](https://wordpress.org/download/releases/7.1.2/) |
| WP-CLI | 2.12.0 | MIT | `runtime/wp-cli/wp-cli.phar` (license embedded in the phar) | [WP-CLI v2.12.0](https://github.com/wp-cli/wp-cli/releases/tag/v2.12.0) |
| yauzl | 3.4.0 (lockfile-resolved) | MIT | Installed production Node dependency in the app package | [yauzl source](https://github.com/thejoshwolfe/yauzl) |
| ssh2 | 1.17.0 | MIT | Installed production Node dependency (`node_modules/ssh2/LICENSE`) | [ssh2 source](https://github.com/mscdex/ssh2) |
| ssh2 dependencies: asn1, bcrypt-pbkdf, safer-buffer, tweetnacl | lockfile-resolved | MIT, BSD-3-Clause, MIT, Unlicense | Each package's own license file in the app package | npm registry |
| tar (node-tar) | 7.5.22 | BlueOak-1.0.0 | Installed production Node dependency (`node_modules/tar/LICENSE.md`) | [node-tar source](https://github.com/isaacs/node-tar) |
| tar dependencies: minipass, chownr, minizlib, yallist, @isaacs/fs-minipass | lockfile-resolved | BlueOak-1.0.0, BlueOak-1.0.0, MIT, ISC, ISC | Each package's own license file in the app package | npm registry |
| Electron | 44.5.1 (lockfile-resolved) | MIT; Electron/Chromium include additional notices | Electron's packaged `LICENSE.electron.txt` and `LICENSES.chromium.html` | [Electron v44.5.1 source](https://github.com/electron/electron/tree/v44.5.1) |
| DM Sans (variable, Latin subset via Fontsource 5.3.0) | 5.3.0 | SIL Open Font License 1.1 | `assets/fonts/DM-Sans-OFL.txt` | [DM Sans source](https://github.com/googlefonts/dm-fonts) |
| Space Grotesk (variable, Latin subset via Fontsource 5.3.0) | 5.3.0 | SIL Open Font License 1.1 | `assets/fonts/Space-Grotesk-OFL.txt` | [Space Grotesk source](https://github.com/floriankarsten/space-grotesk) |
| Inter (variable, Latin subset via Fontsource 5.3.0) | 5.3.0 | SIL Open Font License 1.1 | `assets/fonts/Inter-OFL.txt` | [Inter source](https://github.com/rsms/inter) |
| JetBrains Mono (variable, Latin subset via Fontsource 5.3.0) | 5.3.0 | SIL Open Font License 1.1 | `assets/fonts/JetBrains-Mono-OFL.txt` | [JetBrains Mono source](https://github.com/JetBrains/JetBrainsMono) |
| Nunito (variable, Latin subset via Fontsource 5.3.0) | 5.3.0 | SIL Open Font License 1.1 | `assets/fonts/Nunito-OFL.txt` | [Nunito source](https://github.com/googlefonts/nunito) |
| Plus Jakarta Sans (variable, Latin subset via Fontsource 5.3.0) | 5.3.0 | SIL Open Font License 1.1 | `assets/fonts/Plus-Jakarta-Sans-OFL.txt` | [Plus Jakarta Sans source](https://github.com/tokotype/PlusJakartaSans) |

## Verified Windows package inputs

The runtime preparation script pins the following source archives and rejects any archive whose SHA-256 differs:

| Archive | SHA-256 |
| --- | --- |
| `php-8.4.26-nts-Win32-vs17-x64.zip` | `da68394f9193b7f6b89d0c76861a4034ae10efee7fd55a7255d8118c2acf70d7` |
| `php-8.1.34-nts-Win32-vs16-x64.zip` | `9cfe246cb144076c16f5913a3ef88a474c3dd7e60f0f0c8bb95faf68674016cc` |
| `php-8.2.34-nts-Win32-vs16-x64.zip` | `03249b5c9414c6dbe30276f4a7598bd9d2a7417ee81f709b06b99e9c4a2aff4f` |
| `php-8.3.35-nts-Win32-vs16-x64.zip` | `25a8e2ac9ff30f1d768d1447c09a600617fa6e6082729f6e95f008b59c91fe45` |
| `mariadb-11.8.9-winx64.zip` | `830c46727d9278eae212ae3eca44eeb9e71b2a68704e95f344a64fba7b1963f5` |
| `MinGit-2.55.0.5-64-bit.zip` | `56d7b226b7693196cfc71fef26568f536c4a021ab6c37ff2db4287bed908e96e` |
| `wp-cli-2.12.0.phar` | `ce34ddd838f7351d6759068d09793f26755463b4a4610a5a5c0a97b68220d85c` |

WordPress core is checked file-by-file against the official WordPress.org core checksum API before it is packaged.

### Files removed from the MariaDB package

To keep the installer within NSIS's size limit, the build removes MariaDB files that Brain Press never runs:
- debug symbols (`*.pdb`)
- link libraries (`*.lib`)
- C headers (`include/`)
- the backup and RocksDB tools (`mariabackup.exe`, `mariadb-backup.exe`, `mbstream.exe`, `myrocks_hotbackup`, `sst_dump.exe`, `mariadb-ldb.exe`, `mysql_ldb.exe`)
- the `mysql*`-named executables that are byte-identical copies of a `mariadb-*` executable.

All license, copyright and third-party notice files are kept unchanged. Every other file is the unmodified upstream build. The PHP, Git and WordPress packages are not trimmed.

## GPL source obligations

MariaDB, Git for Windows, and WordPress include GPL-licensed components. The build keeps upstream license/third-party notices and the exact source release URLs above. Before publishing binary installers, Brain Press distributors must provide the corresponding source code and any required installation/build scripts under the applicable GPL terms, or use another compliant source-offer mechanism. Do not treat this notice as legal advice; review each bundled component's full license and distribution terms for the exact release.

The MIT license in [LICENSE](LICENSE) applies to Brain Press's own source only, not to bundled third-party runtimes.