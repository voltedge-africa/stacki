# A 1.4.x profile's `localStorage`

Written by Electron 44 (the version 1.4.x shipped), loading a page from a file, in two launches: the first set the
entries, the second changed `stacki.panelWidth`, removed `stacki.gone` and added `stacki.trace`. The `.ldb` table is
Snappy-compressed and holds the first launch; the `.log` holds the second.
