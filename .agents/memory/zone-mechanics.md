---
name: Mecánicas de zona (Cusco y Huaraz)
description: Leche en Cusco y Todinnito/Gorro/Polo/Chaleco en Huaraz son tipos de canje adicionales, solo en el almacén de su zona y sus mercados.
---

Desde dic-2026 hay dos tipos de canje de zona que el promotor puede elegir además de los de siempre:

- **Leche (Cusco)** (`LECHE_CUSCO`): por bloques 4 = 5 botellas · 10 = 14 · 80 = 104 (81 o más = bloque 80 + bloque 10 = 118). Solo planchas de Todinno / Costa / Pasqualino (mayor a 800 g); 1 a 3 planchas, unidades y minis no llevan leche.
- **Huaraz** (`CANJE_HUARAZ`): por bloques 1 = 1 Gorro · 4 = 1 Gorro + 1 Polo · 10 = 1 Chaleco + 1 Gorro + 1 Polo (80 = 2 bloques de 10). Unidades: 1 = 1 Todinnito, 2 = 2, de 3 a 5 = 2. Minis: ½ plancha = 1 Todinnito, 1 plancha o más = 2.

La zona la define el almacén del mercado (Cusco si su ubicación contiene CUSCO; Huaraz si provincia/distrito/nombre contiene HUARAZ). Los productos `LECHE`, `TODINNITO_CANJE`, `GORRO`, `POLO` y `CHALECO` solo aparecen en el almacén de su zona (o donde ya tengan saldo). El Todinnito de canje es un stock aparte del Panetón 85 g de degustación.

**Why:** Son mecánicas provisionales de Trade Marketing para esas dos zonas; mostrarlas en todas partes permitiría registrar canjes que no corresponden.

**How to apply:** Las escalas viven en Tabla Canjes (`RR-LEC-*`, `RR-HZ-*`, sembradas con `ON CONFLICT DO NOTHING`, editables). El servidor rechaza estos tipos fuera de su zona y la leche con minis. Mantener sincronizados `zoneCanjeItems` (app) y `zoneCanjeItems` (servidor) con las escalas.
