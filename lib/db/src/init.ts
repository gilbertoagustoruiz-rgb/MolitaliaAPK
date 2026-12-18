import { pool } from "./index";

/**
 * Esquema canónico de MolitaliaAPK.
 *
 * Política:
 * - CREATE TABLE / CREATE INDEX IF NOT EXISTS: nunca borra ni reemplaza datos.
 * - ALTER TABLE ... ADD COLUMN IF NOT EXISTS: solo completa columnas faltantes.
 * - inventory e inventory_movements se conservan por compatibilidad/histórico.
 * - El saldo operativo vive en warehouses.stock y warehouse_movements.
 */
export async function ensureDatabaseSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_metadata (
      key text PRIMARY KEY,
      value text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS app_storage_tombstones (
      collection text NOT NULL,
      record_id text NOT NULL,
      deleted_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(collection,record_id)
    );
    ALTER TABLE app_storage_tombstones ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE app_storage_tombstones ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

    CREATE TABLE IF NOT EXISTS markets (
      id text PRIMARY KEY,
      name text NOT NULL DEFAULT '',
      region text,
      department text,
      province text,
      district text,
      status text NOT NULL DEFAULT 'ACTIVO',
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS users (
      id text PRIMARY KEY,
      dni text NOT NULL UNIQUE,
      name text NOT NULL DEFAULT '',
      role text NOT NULL DEFAULT 'PROMOTOR',
      status text NOT NULL DEFAULT 'ACTIVO',
      password_hash text,
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS clients (
      id text PRIMARY KEY,
      code text NOT NULL DEFAULT '',
      name text NOT NULL DEFAULT '',
      market_id text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'ACTIVO',
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS sales (
      id text PRIMARY KEY,
      promoter_id text NOT NULL DEFAULT '',
      client_id text NOT NULL DEFAULT '',
      market_id text NOT NULL DEFAULT '',
      mode text NOT NULL DEFAULT '',
      units numeric NOT NULL DEFAULT 0,
      amount_soles numeric(14,2) NOT NULL DEFAULT 0,
      weight_kg numeric(14,3),
      sale_date timestamptz NOT NULL DEFAULT now(),
      status text NOT NULL DEFAULT 'SINCRONIZADA',
      receipt_photo text,
      exchange_photo text,
      redemption_rule_id text,
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    -- Módulo Dinámicas: dinámicas de canje (programas) y productos de canje. La tabla de cada dinámica
    -- son sus filas en redemption_rules; el servidor siembra las dinámicas y productos por defecto.
    CREATE TABLE IF NOT EXISTS canje_programs (
      id text PRIMARY KEY,
      data jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS canje_items (
      id text PRIMARY KEY,
      data jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS redemption_rules (
      id text PRIMARY KEY,
      code text NOT NULL UNIQUE,
      name text NOT NULL,
      sale_mode text NOT NULL,
      quantity_basis text NOT NULL DEFAULT 'PLANCHAS',
      min_quantity numeric NOT NULL DEFAULT 0,
      max_quantity numeric,
      min_exclusive boolean NOT NULL DEFAULT false,
      repeatable boolean NOT NULL DEFAULT false,
      step_quantity numeric,
      eligible_skus text[] NOT NULL DEFAULT '{}',
      accessory text NOT NULL DEFAULT 'NINGUNO',
      items jsonb NOT NULL DEFAULT '{}',
      valid_from timestamptz,
      valid_to timestamptz,
      priority integer NOT NULL DEFAULT 100,
      status text NOT NULL DEFAULT 'ACTIVO',
      data jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    ALTER TABLE sales ADD COLUMN IF NOT EXISTS redemption_rule_id text;

    CREATE TABLE IF NOT EXISTS trade_approvals (
      id text PRIMARY KEY,
      promoter_id text NOT NULL DEFAULT '',
      client_id text NOT NULL DEFAULT '',
      market_id text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'PENDIENTE',
      requested_at timestamptz NOT NULL DEFAULT now(),
      resolved_at timestamptz,
      resolved_by text,
      resolution_comment text,
      data jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id text PRIMARY KEY,
      promoter_id text NOT NULL DEFAULT '',
      client_id text NOT NULL DEFAULT '',
      market_id text NOT NULL DEFAULT '',
      event_type text NOT NULL DEFAULT '',
      event_date timestamptz NOT NULL DEFAULT now(),
      status text NOT NULL DEFAULT 'SINCRONIZADA',
      photo text,
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS promoter_location_tracking (
      id text PRIMARY KEY,
      promoter_id text NOT NULL DEFAULT '',
      market_id text NOT NULL DEFAULT '',
      client_id text NOT NULL DEFAULT '',
      event_type text NOT NULL DEFAULT 'TRACKING',
      reference_id text,
      latitude numeric(10,7) NOT NULL,
      longitude numeric(10,7) NOT NULL,
      accuracy_meters numeric(10,2),
      battery_level numeric(5,2),
      battery_charging boolean,
      online boolean NOT NULL DEFAULT true,
      source text NOT NULL DEFAULT 'BROWSER_GEOLOCATION',
      recorded_at timestamptz NOT NULL DEFAULT now(),
      synced_at timestamptz NOT NULL DEFAULT now(),
      data jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS promoter_tracking_diagnostics (
      id text PRIMARY KEY,
      promoter_id text NOT NULL DEFAULT '',
      market_id text NOT NULL DEFAULT '',
      client_id text NOT NULL DEFAULT '',
      event_type text NOT NULL DEFAULT 'TRACKING',
      error_code text NOT NULL DEFAULT 'UNKNOWN',
      message text NOT NULL DEFAULT '',
      recorded_at timestamptz NOT NULL DEFAULT now(),
      synced_at timestamptz NOT NULL DEFAULT now(),
      data jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS warehouses (
      id text PRIMARY KEY,
      name text NOT NULL DEFAULT '',
      location text,
      status text NOT NULL DEFAULT 'ACTIVO',
      market_ids text[] NOT NULL DEFAULT '{}',
      stock jsonb NOT NULL DEFAULT '{}',
      data jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS warehouse_movements (
      id text PRIMARY KEY,
      warehouse_id text NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      kind text NOT NULL DEFAULT 'RECARGA',
      item_id text NOT NULL,
      quantity numeric NOT NULL DEFAULT 0,
      actor_id text NOT NULL DEFAULT '',
      movement_date timestamptz NOT NULL DEFAULT now(),
      data jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS transfers (
      id text PRIMARY KEY,
      source_warehouse_id text NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
      destination_warehouse_id text NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
      items jsonb NOT NULL DEFAULT '{}',
      note text,
      status text NOT NULL DEFAULT 'ACTIVO',
      actor_id text NOT NULL DEFAULT '',
      transfer_date timestamptz NOT NULL DEFAULT now(),
      data jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT transfers_distinct_warehouses CHECK (source_warehouse_id <> destination_warehouse_id)
    );

    -- LEGACY/HISTÓRICO. No es fuente de saldo operativo.
    CREATE TABLE IF NOT EXISTS inventory (
      market_id text PRIMARY KEY,
      tasting_stock numeric NOT NULL DEFAULT 0,
      redemption_stock jsonb NOT NULL DEFAULT '{}',
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    -- Historial de eventos de canje/degustación. No es fuente de saldo operativo.
    CREATE TABLE IF NOT EXISTS inventory_movements (
      id text PRIMARY KEY,
      market_id text NOT NULL DEFAULT '',
      kind text NOT NULL DEFAULT '',
      item_id text,
      quantity numeric NOT NULL DEFAULT 0,
      actor_id text NOT NULL DEFAULT '',
      movement_date timestamptz NOT NULL DEFAULT now(),
      status text NOT NULL DEFAULT 'SINCRONIZADA',
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS assignments (
      promoter_id text PRIMARY KEY,
      promoter_dni text,
      market_ids text[] NOT NULL DEFAULT '{}',
      client_ids text[] NOT NULL DEFAULT '{}',
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS session_closures (
      id text PRIMARY KEY,
      promoter_id text NOT NULL DEFAULT '',
      market_id text NOT NULL DEFAULT '',
      client_id text,
      tasting_used numeric NOT NULL DEFAULT 0,
      leads numeric NOT NULL DEFAULT 0,
      closure_date timestamptz NOT NULL DEFAULT now(),
      status text NOT NULL DEFAULT 'SINCRONIZADA',
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS product_prices (
      sku text PRIMARY KEY,
      product text NOT NULL DEFAULT '',
      units_per_package numeric NOT NULL DEFAULT 0,
      unit_price numeric(14,2) NOT NULL DEFAULT 0,
      total_price numeric(14,2) NOT NULL DEFAULT 0,
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS sale_items (
      sale_id text NOT NULL,
      line_no integer NOT NULL,
      sku text NOT NULL,
      product_name text NOT NULL DEFAULT '',
      quantity numeric NOT NULL DEFAULT 0,
      unit_price numeric(14,2) NOT NULL DEFAULT 0,
      amount_soles numeric(14,2) NOT NULL DEFAULT 0,
      mode text NOT NULL DEFAULT '',
      presentation text,
      data jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (sale_id,line_no)
    );

    -- Backfill aditivo: normaliza únicamente ventas cuyo SKU ya está explícito.
    -- La venta original en sales.data nunca se modifica ni se elimina.
    INSERT INTO sale_items
      (sale_id,line_no,sku,product_name,quantity,unit_price,amount_soles,mode,presentation,data)
    SELECT
      s.id,
      lines.ordinality::integer,
      lines.item->>'sku',
      COALESCE(lines.item->>'product',''),
      COALESCE(NULLIF(lines.item->>'units','')::numeric,0),
      COALESCE(NULLIF(lines.item->>'unitPrice','')::numeric,0),
      COALESCE(NULLIF(lines.item->>'units','')::numeric,0) *
        COALESCE(NULLIF(lines.item->>'unitPrice','')::numeric,0),
      s.mode,
      NULLIF(lines.item->>'presentation',''),
      lines.item
    FROM sales s
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(s.data->'planchaLines')='array' THEN s.data->'planchaLines'
        ELSE '[]'::jsonb
      END
    ) WITH ORDINALITY AS lines(item,ordinality)
    WHERE COALESCE(lines.item->>'sku','') <> ''
    ON CONFLICT (sale_id,line_no) DO NOTHING;

    INSERT INTO sale_items
      (sale_id,line_no,sku,product_name,quantity,unit_price,amount_soles,mode,presentation,data)
    SELECT
      s.id,
      1,
      unit_price.key,
      COALESCE(p.product,s.data->>'product',''),
      s.units,
      COALESCE(NULLIF(unit_price.value,'')::numeric,0),
      s.units * COALESCE(NULLIF(unit_price.value,'')::numeric,0),
      s.mode,
      NULLIF(s.data->>'presentation',''),
      jsonb_build_object(
        'sku',unit_price.key,
        'quantity',s.units,
        'unitPrice',COALESCE(NULLIF(unit_price.value,'')::numeric,0),
        'source','historical-unitPrices'
      )
    FROM sales s
    CROSS JOIN LATERAL (
      SELECT key,value
      FROM jsonb_each_text(
        CASE
          WHEN jsonb_typeof(s.data->'unitPrices')='object' THEN s.data->'unitPrices'
          ELSE '{}'::jsonb
        END
      )
      ORDER BY key
      LIMIT 1
    ) AS unit_price
    LEFT JOIN product_prices p ON p.sku=unit_price.key
    WHERE s.mode='UNIDADES'
      AND NOT EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id=s.id)
    ON CONFLICT (sale_id,line_no) DO NOTHING;

    CREATE TABLE IF NOT EXISTS client_categories (
      id text PRIMARY KEY,
      name text NOT NULL UNIQUE,
      status text NOT NULL DEFAULT 'ACTIVO',
      data jsonb NOT NULL DEFAULT '{}',
      record_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    INSERT INTO client_categories (id,name,status,data,record_updated_at)
    VALUES
      ('MIXTO','MIXTO','ACTIVO','{"id":"MIXTO","name":"MIXTO","status":"ACTIVO"}',now()),
      ('CONFETI','CONFETI','ACTIVO','{"id":"CONFETI","name":"CONFETI","status":"ACTIVO"}',now())
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES
      (
        'RR-ESC-001','ESCALA_1','Escala 1','PLANCHAS','UNITS',24,24,false,
        false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],
        'NINGUNO','{"AVENA":2}'::jsonb,10,'ACTIVO',
        '{"description":"24 unidades mini = 1/2 plancha"}'::jsonb
      ),
      (
        'RR-ESC-002','ESCALA_2','Escala 2','UNIDADES','UNITS',1,2,false,
        true,1,ARRAY[]::text[],
        'NINGUNO','{"AVENA":1}'::jsonb,20,'ACTIVO',
        '{"description":"1 unidad = 1 Avena; 2 unidades = 2 Avenas; de 3 a 5 unidades ver Escala 2 · 3 a 5; no aplica a minis 80/85 g"}'::jsonb
      ),
      (
        'RR-ESC-003','ESCALA_3','Escala 3','PLANCHAS','PLANCHAS',1,1,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":3,"SPAGHETTI":1}'::jsonb,30,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-004','ESCALA_4','Escala 4','PLANCHAS','PLANCHAS',4,4,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":12,"SPAGHETTI":3}'::jsonb,40,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005','ESCALA_5','Escala 5','PLANCHAS','PLANCHAS',10,10,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":30,"SPAGHETTI":10}'::jsonb,50,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-M','ESCALA_5_MANDIL','Escala 5 + Mandil','PLANCHAS','PLANCHAS',10,10,false,
        false,null,ARRAY[]::text[],'MANDIL','{"AVENA":30,"SPAGHETTI":10,"MANDIL":1}'::jsonb,51,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-B','ESCALA_5_BATEA','Escala 5 + Batea','PLANCHAS','PLANCHAS',10,10,false,
        false,null,ARRAY[]::text[],'BATEA','{"AVENA":30,"SPAGHETTI":10,"BATEA":1}'::jsonb,52,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-006','ESCALA_6','Escala 6','PLANCHAS','PLANCHAS',80,80,true,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":144,"SPAGHETTI":100}'::jsonb,60,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-006-M','ESCALA_6_MANDIL','Escala 6 + Mandil','PLANCHAS','PLANCHAS',80,80,true,
        false,null,ARRAY[]::text[],'MANDIL','{"AVENA":144,"SPAGHETTI":100,"MANDIL":4}'::jsonb,61,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-006-B','ESCALA_6_BATEA','Escala 6 + Batea','PLANCHAS','PLANCHAS',80,80,true,
        false,null,ARRAY[]::text[],'BATEA','{"AVENA":144,"SPAGHETTI":100,"BATEA":4}'::jsonb,62,'ACTIVO','{}'::jsonb
      ),
      -- 81 planchas o más = dinámica de 80 + dinámica de 10 (como los bloques).
      (
        'RR-ESC-007','ESCALA_7','Escala 7 · 81 planchas o más','PLANCHAS','PLANCHAS',81,null,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":174,"SPAGHETTI":110}'::jsonb,63,'ACTIVO','{"description":"81 planchas o más = Escala 6 (80) + Escala 5 (10)"}'::jsonb
      ),
      (
        'RR-ESC-007-M','ESCALA_7_MANDIL','Escala 7 · 81 planchas o más + Mandil','PLANCHAS','PLANCHAS',81,null,false,
        false,null,ARRAY[]::text[],'MANDIL','{"AVENA":174,"SPAGHETTI":110,"MANDIL":5}'::jsonb,64,'ACTIVO','{"description":"81 planchas o más = Escala 6 (80) + Escala 5 (10), con Mandil"}'::jsonb
      ),
      (
        'RR-ESC-007-B','ESCALA_7_BATEA','Escala 7 · 81 planchas o más + Batea','PLANCHAS','PLANCHAS',81,null,false,
        false,null,ARRAY[]::text[],'BATEA','{"AVENA":174,"SPAGHETTI":110,"BATEA":5}'::jsonb,65,'ACTIVO','{"description":"81 planchas o más = Escala 6 (80) + Escala 5 (10), con Batea"}'::jsonb
      )
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES
      (
        'RR-ESC-003-2-3','ESCALA_3_2_3','Escala 3 · 2 a 3 planchas','PLANCHAS','PLANCHAS',2,3,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":6,"SPAGHETTI":2}'::jsonb,31,'ACTIVO',
        '{"description":"Compatibilidad con dinámica anterior para 2-3 planchas"}'::jsonb
      ),
      (
        'RR-ESC-004-5-7','ESCALA_4_5_7','Escala 4 · 5 a 7 planchas','PLANCHAS','PLANCHAS',5,7,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":15,"SPAGHETTI":4}'::jsonb,41,'ACTIVO',
        '{"description":"Compatibilidad con dinámica anterior para 5-7 planchas"}'::jsonb
      ),
      (
        'RR-ESC-004-8-9','ESCALA_4_8_9','Escala 4 · 8 a 9 planchas','PLANCHAS','PLANCHAS',8,9,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":24,"SPAGHETTI":6}'::jsonb,42,'ACTIVO',
        '{"description":"Compatibilidad con dinámica anterior para 8-9 planchas"}'::jsonb
      ),
      (
        'RR-ESC-005-11-13','ESCALA_5_11_13','Escala 5 · 11 a 13 planchas','PLANCHAS','PLANCHAS',11,13,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":33,"SPAGHETTI":11}'::jsonb,53,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-11-13-M','ESCALA_5_11_13_MANDIL','Escala 5 · 11 a 13 + Mandil','PLANCHAS','PLANCHAS',11,13,false,
        false,null,ARRAY[]::text[],'MANDIL','{"AVENA":33,"SPAGHETTI":11,"MANDIL":1}'::jsonb,54,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-11-13-B','ESCALA_5_11_13_BATEA','Escala 5 · 11 a 13 + Batea','PLANCHAS','PLANCHAS',11,13,false,
        false,null,ARRAY[]::text[],'BATEA','{"AVENA":33,"SPAGHETTI":11,"BATEA":1}'::jsonb,55,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-14-19','ESCALA_5_14_19','Escala 5 · 14 a 19 planchas','PLANCHAS','PLANCHAS',14,19,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":42,"SPAGHETTI":13}'::jsonb,56,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-14-19-M','ESCALA_5_14_19_MANDIL','Escala 5 · 14 a 19 + Mandil','PLANCHAS','PLANCHAS',14,19,false,
        false,null,ARRAY[]::text[],'MANDIL','{"AVENA":42,"SPAGHETTI":13,"MANDIL":1}'::jsonb,57,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-14-19-B','ESCALA_5_14_19_BATEA','Escala 5 · 14 a 19 + Batea','PLANCHAS','PLANCHAS',14,19,false,
        false,null,ARRAY[]::text[],'BATEA','{"AVENA":42,"SPAGHETTI":13,"BATEA":1}'::jsonb,58,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-20-79','ESCALA_5_20_79','Escala 5 · 20 a 79 planchas','PLANCHAS','PLANCHAS',20,79,false,
        false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":60,"SPAGHETTI":20}'::jsonb,59,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-20-79-M','ESCALA_5_20_79_MANDIL','Escala 5 · 20 a 79 + Mandil','PLANCHAS','PLANCHAS',20,79,false,
        false,null,ARRAY[]::text[],'MANDIL','{"AVENA":60,"SPAGHETTI":20,"MANDIL":2}'::jsonb,59,'ACTIVO','{}'::jsonb
      ),
      (
        'RR-ESC-005-20-79-B','ESCALA_5_20_79_BATEA','Escala 5 · 20 a 79 + Batea','PLANCHAS','PLANCHAS',20,79,false,
        false,null,ARRAY[]::text[],'BATEA','{"AVENA":60,"SPAGHETTI":20,"BATEA":2}'::jsonb,59,'ACTIVO','{}'::jsonb
      )
    ON CONFLICT (id) DO NOTHING;

    -- Escala TRADICIONAL NUEVA (id RR-EXB-*, programa EXCEPCIONAL_BATEAS): desde el 25/11/2026, el promotor elige Nueva o Antigua.
    -- Por bloques como la Tradicional: 1 = 1 Batea · 4 = 9 Avena + 2 Spaghetti + 1 Batea · 10 = 24 Avena + 6 Spaghetti + 3 Bateas
    -- · 80 = 144 Avena + 95 Spaghetti + 6 Bateas · 81 o más = bloque 80 + bloque 10.
    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES
      ('RR-EXB-MINI-HALF','EXB_MINI_MEDIA','Tradicional nueva · Minis 1/2 plancha','PLANCHAS','UNITS',24,24,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"AVENA":2}'::jsonb,10,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"Minis: 1/2 plancha (24 und) = 2 Avenas"}'::jsonb),
      ('RR-EXB-MINI-1','EXB_MINI_1','Tradicional nueva · Minis 1 plancha o más','PLANCHAS','PLANCHAS',1,null,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"AVENA":4}'::jsonb,5,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"Minis: 1 plancha o más = 4 Avenas"}'::jsonb),
      ('RR-EXB-UNI-1-2','EXB_UNI_1_2','Tradicional nueva · 1 a 2 unidades','UNIDADES','UNITS',1,2,false,true,1,ARRAY[]::text[],'NINGUNO','{"AVENA":1}'::jsonb,20,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"1 unidad = 1 Avena; 2 unidades = 2 Avenas"}'::jsonb),
      ('RR-EXB-UNI-3-5','EXB_UNI_3_5','Tradicional nueva · 3 a 5 unidades','UNIDADES','UNITS',3,5,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":2}'::jsonb,21,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"3 a 5 unidades = 2 Avenas"}'::jsonb),
      ('RR-EXB-P1','EXB_PLANCHAS_1','Tradicional nueva · 1 plancha','PLANCHAS','PLANCHAS',1,1,false,false,null,ARRAY[]::text[],'NINGUNO','{"BATEA":1}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"1 plancha = 1 Batea"}'::jsonb),
      ('RR-EXB-P2','EXB_PLANCHAS_2','Tradicional nueva · 2 a 3 planchas','PLANCHAS','PLANCHAS',2,3,false,false,null,ARRAY[]::text[],'NINGUNO','{"BATEA":2}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"2 a 3 planchas = 2 Bateas"}'::jsonb),
      ('RR-EXB-P4','EXB_PLANCHAS_4','Tradicional nueva · 4 planchas','PLANCHAS','PLANCHAS',4,4,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":9,"SPAGHETTI":2,"BATEA":1}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"4 planchas = 9 Avena + 2 Spaghetti + 1 Batea"}'::jsonb),
      ('RR-EXB-P5','EXB_PLANCHAS_5','Tradicional nueva · 5 a 7 planchas','PLANCHAS','PLANCHAS',5,7,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":9,"SPAGHETTI":2,"BATEA":2}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"5 a 7 planchas = 9 Avena + 2 Spaghetti + 2 Bateas"}'::jsonb),
      ('RR-EXB-P8','EXB_PLANCHAS_8','Tradicional nueva · 8 a 9 planchas','PLANCHAS','PLANCHAS',8,9,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":18,"SPAGHETTI":4,"BATEA":2}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"8 a 9 planchas = 18 Avena + 4 Spaghetti + 2 Bateas"}'::jsonb),
      ('RR-EXB-P10','EXB_PLANCHAS_10','Tradicional nueva · 10 planchas','PLANCHAS','PLANCHAS',10,10,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":24,"SPAGHETTI":6,"BATEA":3}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"10 planchas = 24 Avena + 6 Spaghetti + 3 Bateas"}'::jsonb),
      ('RR-EXB-P11','EXB_PLANCHAS_11','Tradicional nueva · 11 a 13 planchas','PLANCHAS','PLANCHAS',11,13,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":24,"SPAGHETTI":6,"BATEA":4}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"11 a 13 planchas = 24 Avena + 6 Spaghetti + 4 Bateas"}'::jsonb),
      ('RR-EXB-P14','EXB_PLANCHAS_14','Tradicional nueva · 14 a 19 planchas','PLANCHAS','PLANCHAS',14,19,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":33,"SPAGHETTI":8,"BATEA":4}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"14 a 19 planchas = 33 Avena + 8 Spaghetti + 4 Bateas"}'::jsonb),
      ('RR-EXB-P20','EXB_PLANCHAS_20','Tradicional nueva · 20 a 79 planchas','PLANCHAS','PLANCHAS',20,79,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":48,"SPAGHETTI":12,"BATEA":6}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"20 a 79 planchas = 48 Avena + 12 Spaghetti + 6 Bateas"}'::jsonb),
      ('RR-EXB-P80','EXB_PLANCHAS_80','Tradicional nueva · 80 planchas','PLANCHAS','PLANCHAS',80,80,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":144,"SPAGHETTI":95,"BATEA":6}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"80 planchas = 144 Avena + 95 Spaghetti + 6 Bateas"}'::jsonb),
      ('RR-EXB-P81','EXB_PLANCHAS_81','Tradicional nueva · 81 planchas o más','PLANCHAS','PLANCHAS',81,null,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":168,"SPAGHETTI":101,"BATEA":9}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_BATEAS","description":"81 planchas o más = 168 Avena + 101 Spaghetti + 9 Bateas"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;

    -- Escala SOLO AVENA ANTIGUA (ventas anteriores al 25/11 o cuando el promotor elige 'Antigua'), por bloques.
    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES
      ('RR-SAVA-MINI-HALF','SAVA_MINI_MEDIA','Solo Avena antigua · Minis 1/2 plancha','PLANCHAS','UNITS',24,24,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"AVENA":2}'::jsonb,10,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"Minis: 1/2 plancha (24 und) = 2 Avenas"}'::jsonb),
      ('RR-SAVA-MINI-1','SAVA_MINI_1','Solo Avena antigua · Minis 1 plancha o más','PLANCHAS','PLANCHAS',1,null,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"AVENA":4}'::jsonb,5,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"Minis: 1 plancha o más = 4 Avenas"}'::jsonb),
      ('RR-SAVA-UNI-1-2','SAVA_UNI_1_2','Solo Avena antigua · 1 a 2 unidades','UNIDADES','UNITS',1,2,false,true,1,ARRAY[]::text[],'NINGUNO','{"AVENA":1}'::jsonb,20,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"1 unidad = 1 Avena; 2 unidades = 2 Avenas"}'::jsonb),
      ('RR-SAVA-UNI-3-5','SAVA_UNI_3_5','Solo Avena antigua · 3 a 5 unidades','UNIDADES','UNITS',3,5,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":2}'::jsonb,21,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"3 a 5 unidades = 2 Avenas"}'::jsonb),
      ('RR-SAVA-P1','SAVA_PLANCHAS_1','Solo Avena antigua · 1 plancha','PLANCHAS','PLANCHAS',1,1,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":6}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"1 plancha = 6 Avena"}'::jsonb),
      ('RR-SAVA-P2','SAVA_PLANCHAS_2','Solo Avena antigua · 2 a 3 planchas','PLANCHAS','PLANCHAS',2,3,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":12}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"2 a 3 planchas = 12 Avena"}'::jsonb),
      ('RR-SAVA-P4','SAVA_PLANCHAS_4','Solo Avena antigua · 4 planchas','PLANCHAS','PLANCHAS',4,4,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":24}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"4 planchas = 24 Avena"}'::jsonb),
      ('RR-SAVA-P5','SAVA_PLANCHAS_5','Solo Avena antigua · 5 a 7 planchas','PLANCHAS','PLANCHAS',5,7,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":30}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"5 a 7 planchas = 30 Avena"}'::jsonb),
      ('RR-SAVA-P8','SAVA_PLANCHAS_8','Solo Avena antigua · 8 a 9 planchas','PLANCHAS','PLANCHAS',8,9,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":48}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"8 a 9 planchas = 48 Avena"}'::jsonb),
      ('RR-SAVA-P10','SAVA_PLANCHAS_10','Solo Avena antigua · 10 planchas','PLANCHAS','PLANCHAS',10,10,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":60}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"10 planchas = 60 Avena"}'::jsonb),
      ('RR-SAVA-P11','SAVA_PLANCHAS_11','Solo Avena antigua · 11 a 13 planchas','PLANCHAS','PLANCHAS',11,13,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":66}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"11 a 13 planchas = 66 Avena"}'::jsonb),
      ('RR-SAVA-P14','SAVA_PLANCHAS_14','Solo Avena antigua · 14 a 19 planchas','PLANCHAS','PLANCHAS',14,19,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":84}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"14 a 19 planchas = 84 Avena"}'::jsonb),
      ('RR-SAVA-P20','SAVA_PLANCHAS_20','Solo Avena antigua · 20 a 79 planchas','PLANCHAS','PLANCHAS',20,79,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":120}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"20 a 79 planchas = 120 Avena"}'::jsonb),
      ('RR-SAVA-P80','SAVA_PLANCHAS_80','Solo Avena antigua · 80 planchas','PLANCHAS','PLANCHAS',80,80,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":432}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"80 planchas = 432 Avena"}'::jsonb),
      ('RR-SAVA-P81','SAVA_PLANCHAS_81','Solo Avena antigua · 81 planchas o más','PLANCHAS','PLANCHAS',81,null,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":492}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA_ANTIGUA","description":"81 planchas o más = 492 Avena"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;

    -- Escala EXCEPCIONAL ANTIGUA (ventas anteriores al 25/11 o cuando el promotor elige 'Antigua'), por bloques.
    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES
      ('RR-EXCA-MINI-HALF','EXCA_MINI_MEDIA','Excepcional antigua · Minis 1/2 plancha','PLANCHAS','UNITS',24,24,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"SPAGHETTI":1}'::jsonb,10,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"Minis: 1/2 plancha (24 und) = 1 Spaghetti"}'::jsonb),
      ('RR-EXCA-MINI-1','EXCA_MINI_1','Excepcional antigua · Minis 1 plancha o más','PLANCHAS','PLANCHAS',1,null,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"SPAGHETTI":2}'::jsonb,5,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"Minis: 1 plancha o más = 2 Spaghetti"}'::jsonb),
      ('RR-EXCA-UNI','EXCA_UNI','Excepcional antigua · 1 a 5 unidades','UNIDADES','UNITS',1,5,false,true,1,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":1}'::jsonb,20,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"1 a 5 unidades = 1 Spaghetti por unidad"}'::jsonb),
      ('RR-EXCA-P1','EXCA_PLANCHAS_1','Excepcional antigua · 1 plancha','PLANCHAS','PLANCHAS',1,1,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":2}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"1 plancha = 2 Spaghetti"}'::jsonb),
      ('RR-EXCA-P2','EXCA_PLANCHAS_2','Excepcional antigua · 2 a 3 planchas','PLANCHAS','PLANCHAS',2,3,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":4}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"2 a 3 planchas = 4 Spaghetti"}'::jsonb),
      ('RR-EXCA-P4','EXCA_PLANCHAS_4','Excepcional antigua · 4 planchas','PLANCHAS','PLANCHAS',4,4,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":8}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"4 planchas = 8 Spaghetti"}'::jsonb),
      ('RR-EXCA-P5','EXCA_PLANCHAS_5','Excepcional antigua · 5 a 7 planchas','PLANCHAS','PLANCHAS',5,7,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":10}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"5 a 7 planchas = 10 Spaghetti"}'::jsonb),
      ('RR-EXCA-P8','EXCA_PLANCHAS_8','Excepcional antigua · 8 a 9 planchas','PLANCHAS','PLANCHAS',8,9,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":16}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"8 a 9 planchas = 16 Spaghetti"}'::jsonb),
      ('RR-EXCA-P10','EXCA_PLANCHAS_10','Excepcional antigua · 10 planchas','PLANCHAS','PLANCHAS',10,10,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":20}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"10 planchas = 20 Spaghetti"}'::jsonb),
      ('RR-EXCA-P11','EXCA_PLANCHAS_11','Excepcional antigua · 11 a 13 planchas','PLANCHAS','PLANCHAS',11,13,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":22}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"11 a 13 planchas = 22 Spaghetti"}'::jsonb),
      ('RR-EXCA-P14','EXCA_PLANCHAS_14','Excepcional antigua · 14 a 19 planchas','PLANCHAS','PLANCHAS',14,19,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":28}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"14 a 19 planchas = 28 Spaghetti"}'::jsonb),
      ('RR-EXCA-P20','EXCA_PLANCHAS_20','Excepcional antigua · 20 a 79 planchas','PLANCHAS','PLANCHAS',20,79,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":40}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"20 a 79 planchas = 40 Spaghetti"}'::jsonb),
      ('RR-EXCA-P80','EXCA_PLANCHAS_80','Excepcional antigua · 80 planchas','PLANCHAS','PLANCHAS',80,80,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":160}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"80 planchas = 160 Spaghetti"}'::jsonb),
      ('RR-EXCA-P81','EXCA_PLANCHAS_81','Excepcional antigua · 81 planchas o más','PLANCHAS','PLANCHAS',81,null,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":180}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL_ANTIGUA","description":"81 planchas o más = 180 Spaghetti"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;

    -- Escala SOLO AVENA: en todos los almacenes, el promotor la elige en cada venta.
    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES
      ('RR-SAV-MINI-HALF','SAV_MINI_MEDIA','Solo Avena · Minis 1/2 plancha','PLANCHAS','UNITS',24,24,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"AVENA":2}'::jsonb,10,'ACTIVO','{"program":"SOLO_AVENA","description":"Minis: 1/2 plancha (24 und) = 2 Avenas"}'::jsonb),
      ('RR-SAV-MINI-1','SAV_MINI_1','Solo Avena · Minis 1 plancha o más','PLANCHAS','PLANCHAS',1,null,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"AVENA":4}'::jsonb,5,'ACTIVO','{"program":"SOLO_AVENA","description":"Minis: 1 plancha o más = 4 Avenas"}'::jsonb),
      ('RR-SAV-UNI-1-2','SAV_UNI_1_2','Solo Avena · 1 a 2 unidades','UNIDADES','UNITS',1,2,false,true,1,ARRAY[]::text[],'NINGUNO','{"AVENA":1}'::jsonb,20,'ACTIVO','{"program":"SOLO_AVENA","description":"1 unidad = 1 Avena; 2 unidades = 2 Avenas"}'::jsonb),
      ('RR-SAV-UNI-3-5','SAV_UNI_3_5','Solo Avena · 3 a 5 unidades','UNIDADES','UNITS',3,5,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":2}'::jsonb,21,'ACTIVO','{"program":"SOLO_AVENA","description":"3 a 5 unidades = 2 Avenas"}'::jsonb),
      ('RR-SAV-P1','SAV_PLANCHAS_1','Solo Avena · 1 plancha','PLANCHAS','PLANCHAS',1,1,false,false,null,ARRAY[]::text[],'NINGUNO','{"BATEA":1}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"1 plancha = 1 Batea"}'::jsonb),
      ('RR-SAV-P2','SAV_PLANCHAS_2','Solo Avena · 2 a 3 planchas','PLANCHAS','PLANCHAS',2,3,false,false,null,ARRAY[]::text[],'NINGUNO','{"BATEA":2}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"2 a 3 planchas = 2 Bateas"}'::jsonb),
      ('RR-SAV-P4','SAV_PLANCHAS_4','Solo Avena · 4 planchas','PLANCHAS','PLANCHAS',4,4,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":18,"BATEA":1}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"4 planchas = 18 Avena + 1 Batea"}'::jsonb),
      ('RR-SAV-P5','SAV_PLANCHAS_5','Solo Avena · 5 a 7 planchas','PLANCHAS','PLANCHAS',5,7,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":18,"BATEA":2}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"5 a 7 planchas = 18 Avena + 2 Bateas"}'::jsonb),
      ('RR-SAV-P8','SAV_PLANCHAS_8','Solo Avena · 8 a 9 planchas','PLANCHAS','PLANCHAS',8,9,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":36,"BATEA":2}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"8 a 9 planchas = 36 Avena + 2 Bateas"}'::jsonb),
      ('RR-SAV-P10','SAV_PLANCHAS_10','Solo Avena · 10 planchas','PLANCHAS','PLANCHAS',10,10,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":42,"BATEA":3}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"10 planchas = 42 Avena + 3 Bateas"}'::jsonb),
      ('RR-SAV-P11','SAV_PLANCHAS_11','Solo Avena · 11 a 13 planchas','PLANCHAS','PLANCHAS',11,13,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":42,"BATEA":4}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"11 a 13 planchas = 42 Avena + 4 Bateas"}'::jsonb),
      ('RR-SAV-P14','SAV_PLANCHAS_14','Solo Avena · 14 a 19 planchas','PLANCHAS','PLANCHAS',14,19,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":60,"BATEA":4}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"14 a 19 planchas = 60 Avena + 4 Bateas"}'::jsonb),
      ('RR-SAV-P20','SAV_PLANCHAS_20','Solo Avena · 20 a 79 planchas','PLANCHAS','PLANCHAS',20,79,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":84,"BATEA":6}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"20 a 79 planchas = 84 Avena + 6 Bateas"}'::jsonb),
      ('RR-SAV-P80','SAV_PLANCHAS_80','Solo Avena · 80 planchas','PLANCHAS','PLANCHAS',80,80,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":394,"BATEA":6}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"80 planchas = 394 Avena + 6 Bateas"}'::jsonb),
      ('RR-SAV-P81','SAV_PLANCHAS_81','Solo Avena · 81 planchas o más','PLANCHAS','PLANCHAS',81,null,false,false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":436,"BATEA":9}'::jsonb,30,'ACTIVO','{"program":"SOLO_AVENA","description":"81 planchas o más = 436 Avena + 9 Bateas"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;

    -- Escala EXCEPCIONAL (solo Spaghetti), para almacenes sin Avena (p. ej.
    -- Productores y La Parada): el promotor elige Tradicional o Excepcional.
    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES
      ('RR-EXC-MINI-HALF','EXC_MINI_MEDIA','Excepcional · Minis 1/2 plancha','PLANCHAS','UNITS',24,24,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"SPAGHETTI":1}'::jsonb,10,'ACTIVO','{"program":"EXCEPCIONAL","description":"Minis: 1/2 plancha (24 und) = 1 Spaghetti"}'::jsonb),
      ('RR-EXC-MINI-1','EXC_MINI_PLANCHAS','Excepcional · Minis 1 plancha o más','PLANCHAS','PLANCHAS',1,null,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"SPAGHETTI":2}'::jsonb,5,'ACTIVO','{"program":"EXCEPCIONAL","description":"Minis: 1 plancha o más = 2 Spaghetti fijo"}'::jsonb),
      ('RR-EXC-UNI','EXC_UNIDADES','Excepcional · Unidades','UNIDADES','UNITS',1,5,false,true,1,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":1}'::jsonb,20,'ACTIVO','{"program":"EXCEPCIONAL","description":"1 Spaghetti por unidad (1 a 5 und)"}'::jsonb),
      ('RR-EXC-P1','EXC_PLANCHAS_1','Excepcional · 1 plancha','PLANCHAS','PLANCHAS',1,1,false,false,null,ARRAY[]::text[],'NINGUNO','{"BATEA":1}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"1 plancha = 1 Batea"}'::jsonb),
      ('RR-EXC-P2','EXC_PLANCHAS_2','Excepcional · 2 a 3 planchas','PLANCHAS','PLANCHAS',2,3,false,false,null,ARRAY[]::text[],'NINGUNO','{"BATEA":2}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"2 a 3 planchas = 2 Bateas"}'::jsonb),
      ('RR-EXC-P4','EXC_PLANCHAS_4','Excepcional · 4 planchas','PLANCHAS','PLANCHAS',4,4,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":6,"BATEA":1}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"4 planchas = 6 Spaghetti + 1 Batea"}'::jsonb),
      ('RR-EXC-P5','EXC_PLANCHAS_5','Excepcional · 5 a 7 planchas','PLANCHAS','PLANCHAS',5,7,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":6,"BATEA":2}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"5 a 7 planchas = 6 Spaghetti + 2 Bateas"}'::jsonb),
      ('RR-EXC-P8','EXC_PLANCHAS_8','Excepcional · 8 a 9 planchas','PLANCHAS','PLANCHAS',8,9,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":12,"BATEA":2}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"8 a 9 planchas = 12 Spaghetti + 2 Bateas"}'::jsonb),
      ('RR-EXC-P10','EXC_PLANCHAS_10','Excepcional · 10 planchas','PLANCHAS','PLANCHAS',10,10,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":13,"BATEA":3}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"10 planchas = 13 Spaghetti + 3 Bateas"}'::jsonb),
      ('RR-EXC-P11','EXC_PLANCHAS_11','Excepcional · 11 a 13 planchas','PLANCHAS','PLANCHAS',11,13,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":13,"BATEA":4}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"11 a 13 planchas = 13 Spaghetti + 4 Bateas"}'::jsonb),
      ('RR-EXC-P14','EXC_PLANCHAS_14','Excepcional · 14 a 19 planchas','PLANCHAS','PLANCHAS',14,19,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":19,"BATEA":4}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"14 a 19 planchas = 19 Spaghetti + 4 Bateas"}'::jsonb),
      ('RR-EXC-P20','EXC_PLANCHAS_20','Excepcional · 20 a 79 planchas','PLANCHAS','PLANCHAS',20,79,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":26,"BATEA":6}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"20 a 79 planchas = 26 Spaghetti + 6 Bateas"}'::jsonb),
      ('RR-EXC-P80','EXC_PLANCHAS_80','Excepcional · 80 planchas','PLANCHAS','PLANCHAS',80,80,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":147,"BATEA":6}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"80 planchas = 147 Spaghetti + 6 Bateas"}'::jsonb),
      ('RR-EXC-P81','EXC_PLANCHAS_81','Excepcional · 81 planchas o más','PLANCHAS','PLANCHAS',81,null,false,false,null,ARRAY[]::text[],'NINGUNO','{"SPAGHETTI":160,"BATEA":9}'::jsonb,30,'ACTIVO','{"program":"EXCEPCIONAL","description":"81 planchas o más = 160 Spaghetti + 9 Bateas"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;

    -- Mecánica LECHE CUSCO (programa LECHE_CUSCO): solo en el almacén de Cusco y sus mercados.
    -- Por bloques como la Tradicional: 4 = 5 botellas · 10 = 14 · 80 = 40 · 81 o más = bloque 80 + bloque 10 (54).
    -- 1 a 3 planchas, unidades y minis no llevan leche.
    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES
      ('RR-LEC-P4','LEC_PLANCHAS_4','Leche Cusco · 4 planchas','PLANCHAS','PLANCHAS',4,4,false,false,null,ARRAY[]::text[],'NINGUNO','{"LECHE":5}'::jsonb,30,'ACTIVO','{"program":"LECHE_CUSCO","description":"4 planchas = 5 botellas de leche"}'::jsonb),
      ('RR-LEC-P5','LEC_PLANCHAS_5','Leche Cusco · 5 a 7 planchas','PLANCHAS','PLANCHAS',5,7,false,false,null,ARRAY[]::text[],'NINGUNO','{"LECHE":5}'::jsonb,30,'ACTIVO','{"program":"LECHE_CUSCO","description":"5 a 7 planchas = 5 botellas de leche"}'::jsonb),
      ('RR-LEC-P8','LEC_PLANCHAS_8','Leche Cusco · 8 a 9 planchas','PLANCHAS','PLANCHAS',8,9,false,false,null,ARRAY[]::text[],'NINGUNO','{"LECHE":10}'::jsonb,30,'ACTIVO','{"program":"LECHE_CUSCO","description":"8 a 9 planchas = 10 botellas de leche"}'::jsonb),
      ('RR-LEC-P10','LEC_PLANCHAS_10','Leche Cusco · 10 planchas','PLANCHAS','PLANCHAS',10,10,false,false,null,ARRAY[]::text[],'NINGUNO','{"LECHE":14}'::jsonb,30,'ACTIVO','{"program":"LECHE_CUSCO","description":"10 planchas = 14 botellas de leche"}'::jsonb),
      ('RR-LEC-P11','LEC_PLANCHAS_11','Leche Cusco · 11 a 13 planchas','PLANCHAS','PLANCHAS',11,13,false,false,null,ARRAY[]::text[],'NINGUNO','{"LECHE":14}'::jsonb,30,'ACTIVO','{"program":"LECHE_CUSCO","description":"11 a 13 planchas = 14 botellas de leche"}'::jsonb),
      ('RR-LEC-P14','LEC_PLANCHAS_14','Leche Cusco · 14 a 19 planchas','PLANCHAS','PLANCHAS',14,19,false,false,null,ARRAY[]::text[],'NINGUNO','{"LECHE":19}'::jsonb,30,'ACTIVO','{"program":"LECHE_CUSCO","description":"14 a 19 planchas = 19 botellas de leche"}'::jsonb),
      ('RR-LEC-P20','LEC_PLANCHAS_20','Leche Cusco · 20 a 79 planchas','PLANCHAS','PLANCHAS',20,79,false,false,null,ARRAY[]::text[],'NINGUNO','{"LECHE":28}'::jsonb,30,'ACTIVO','{"program":"LECHE_CUSCO","description":"20 a 79 planchas = 28 botellas de leche"}'::jsonb),
      ('RR-LEC-P80','LEC_PLANCHAS_80','Leche Cusco · 80 planchas','PLANCHAS','PLANCHAS',80,80,false,false,null,ARRAY[]::text[],'NINGUNO','{"LECHE":40}'::jsonb,30,'ACTIVO','{"program":"LECHE_CUSCO","description":"80 planchas = 40 botellas de leche"}'::jsonb),
      ('RR-LEC-P81','LEC_PLANCHAS_81','Leche Cusco · 81 planchas o más','PLANCHAS','PLANCHAS',81,null,false,false,null,ARRAY[]::text[],'NINGUNO','{"LECHE":54}'::jsonb,30,'ACTIVO','{"program":"LECHE_CUSCO","description":"81 planchas o más = 54 botellas de leche (40 + 14)"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;

    -- Mecánica HUARAZ (programa CANJE_HUARAZ): solo en el almacén de Huaraz y sus mercados.
    -- Por bloques: 1 = 1 Gorro · 4 = 1 Gorro + 1 Polo · 10 = 1 Chaleco + 1 Gorro + 1 Polo (80 = 2 bloques de 10).
    -- Unidades: 1 = 1 Todinnito, 2 = 2, de 3 a 5 = 2. Minis: 1/2 plancha = 1 Todinnito, 1 plancha o más = 2.
    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES
      ('RR-HZ-MINI-HALF','HZ_MINI_MEDIA','Huaraz · Minis 1/2 plancha','PLANCHAS','UNITS',24,24,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"TODINNITO_CANJE":1}'::jsonb,10,'ACTIVO','{"program":"CANJE_HUARAZ","description":"Minis: 1/2 plancha (24 und) = 1 Todinnito"}'::jsonb),
      ('RR-HZ-MINI-1','HZ_MINI_1','Huaraz · Minis 1 plancha o más','PLANCHAS','PLANCHAS',1,null,false,false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"TODINNITO_CANJE":2}'::jsonb,5,'ACTIVO','{"program":"CANJE_HUARAZ","description":"Minis: 1 plancha o más = 2 Todinnitos"}'::jsonb),
      ('RR-HZ-UNI-1-2','HZ_UNI_1_2','Huaraz · 1 a 2 unidades','UNIDADES','UNITS',1,2,false,true,1,ARRAY[]::text[],'NINGUNO','{"TODINNITO_CANJE":1}'::jsonb,20,'ACTIVO','{"program":"CANJE_HUARAZ","description":"1 unidad = 1 Todinnito; 2 unidades = 2 Todinnitos"}'::jsonb),
      ('RR-HZ-UNI-3-5','HZ_UNI_3_5','Huaraz · 3 a 5 unidades','UNIDADES','UNITS',3,5,false,false,null,ARRAY[]::text[],'NINGUNO','{"TODINNITO_CANJE":2}'::jsonb,21,'ACTIVO','{"program":"CANJE_HUARAZ","description":"3 a 5 unidades = 2 Todinnitos"}'::jsonb),
      ('RR-HZ-P1','HZ_PLANCHAS_1','Huaraz · 1 plancha','PLANCHAS','PLANCHAS',1,1,false,false,null,ARRAY[]::text[],'NINGUNO','{"GORRO":1}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"1 plancha = 1 Gorro"}'::jsonb),
      ('RR-HZ-P2','HZ_PLANCHAS_2','Huaraz · 2 a 3 planchas','PLANCHAS','PLANCHAS',2,3,false,false,null,ARRAY[]::text[],'NINGUNO','{"GORRO":2}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"2 a 3 planchas = 2 Gorro"}'::jsonb),
      ('RR-HZ-P4','HZ_PLANCHAS_4','Huaraz · 4 planchas','PLANCHAS','PLANCHAS',4,4,false,false,null,ARRAY[]::text[],'NINGUNO','{"GORRO":1,"POLO":1}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"4 planchas = 1 Gorro + 1 Polo"}'::jsonb),
      ('RR-HZ-P5','HZ_PLANCHAS_5','Huaraz · 5 a 7 planchas','PLANCHAS','PLANCHAS',5,7,false,false,null,ARRAY[]::text[],'NINGUNO','{"GORRO":2,"POLO":1}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"5 a 7 planchas = 2 Gorro + 1 Polo"}'::jsonb),
      ('RR-HZ-P8','HZ_PLANCHAS_8','Huaraz · 8 a 9 planchas','PLANCHAS','PLANCHAS',8,9,false,false,null,ARRAY[]::text[],'NINGUNO','{"GORRO":2,"POLO":2}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"8 a 9 planchas = 2 Gorro + 2 Polo"}'::jsonb),
      ('RR-HZ-P10','HZ_PLANCHAS_10','Huaraz · 10 planchas','PLANCHAS','PLANCHAS',10,10,false,false,null,ARRAY[]::text[],'NINGUNO','{"CHALECO":1,"GORRO":1,"POLO":1}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"10 planchas = 1 Chaleco + 1 Gorro + 1 Polo"}'::jsonb),
      ('RR-HZ-P11','HZ_PLANCHAS_11','Huaraz · 11 a 13 planchas','PLANCHAS','PLANCHAS',11,13,false,false,null,ARRAY[]::text[],'NINGUNO','{"CHALECO":1,"GORRO":2,"POLO":1}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"11 a 13 planchas = 1 Chaleco + 2 Gorro + 1 Polo"}'::jsonb),
      ('RR-HZ-P14','HZ_PLANCHAS_14','Huaraz · 14 a 19 planchas','PLANCHAS','PLANCHAS',14,19,false,false,null,ARRAY[]::text[],'NINGUNO','{"CHALECO":1,"GORRO":2,"POLO":2}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"14 a 19 planchas = 1 Chaleco + 2 Gorro + 2 Polo"}'::jsonb),
      ('RR-HZ-P20','HZ_PLANCHAS_20','Huaraz · 20 a 79 planchas','PLANCHAS','PLANCHAS',20,79,false,false,null,ARRAY[]::text[],'NINGUNO','{"CHALECO":2,"GORRO":2,"POLO":2}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"20 a 79 planchas = 2 Chaleco + 2 Gorro + 2 Polo"}'::jsonb),
      ('RR-HZ-P80','HZ_PLANCHAS_80','Huaraz · 80 planchas','PLANCHAS','PLANCHAS',80,80,false,false,null,ARRAY[]::text[],'NINGUNO','{"CHALECO":2,"GORRO":2,"POLO":2}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"80 planchas = 2 Chaleco + 2 Gorro + 2 Polo"}'::jsonb),
      ('RR-HZ-P81','HZ_PLANCHAS_81','Huaraz · 81 planchas o más','PLANCHAS','PLANCHAS',81,null,false,false,null,ARRAY[]::text[],'NINGUNO','{"CHALECO":3,"GORRO":3,"POLO":3}'::jsonb,30,'ACTIVO','{"program":"CANJE_HUARAZ","description":"81 planchas o más = 3 Chaleco + 3 Gorro + 3 Polo"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;

    -- Planchas solo de minis (Todinnito 85 g, Mini Costa Minions 80 g, Mini Costa
    -- Jurassic 80 g): desde 1 plancha, 4 Avenas fijas (no se multiplica).
    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES (
      'RR-ESC-MINI-1','ESCALA_MINIS','Escala Minis · 1 plancha o más','PLANCHAS','PLANCHAS',1,null,false,
      false,null,ARRAY['TODINNITO-85','MINI-COSTA-MINIONS-80','MINI-COSTA-JURASSIC-80'],'NINGUNO','{"AVENA":4}'::jsonb,5,'ACTIVO',
      '{"description":"Solo minis 80/85 g: 1 plancha o más = 4 Avenas (1/2 plancha = Escala 1)"}'::jsonb
    )
    ON CONFLICT (id) DO NOTHING;

    -- Ventas por unidad de 3 a 5 unidades: 2 Avenas (no se repite por unidad).
    INSERT INTO redemption_rules (
      id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
      repeatable,step_quantity,eligible_skus,accessory,items,priority,status,data
    ) VALUES (
      'RR-ESC-002-3-5','ESCALA_2_3_5','Escala 2 · 3 a 5 unidades','UNIDADES','UNITS',3,5,false,
      false,null,ARRAY[]::text[],'NINGUNO','{"AVENA":2}'::jsonb,21,'ACTIVO',
      '{"description":"3, 4 o 5 unidades = 2 Avenas; no aplica a minis 80/85 g"}'::jsonb
    )
    ON CONFLICT (id) DO NOTHING;

    -- Canje Excepcional: se elimina el tramo de 30 planchas (65 Spaghetti).
    DELETE FROM redemption_rules WHERE id='RR-EXC-P30';
    -- Excepcional oficial (Spaghetti + Batea): 80 planchas o más = 140 Spaghetti + 4 Bateas.
    UPDATE redemption_rules SET items='{"SPAGHETTI":140,"BATEA":4}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('80 planchas o más = 140 Spaghetti + 4 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P80' AND (items->>'SPAGHETTI')::int = 160;
    -- Excepcional y Solo Avena se arman por bloques como la Tradicional (5 planchas = bloque de 4 + bloque de 1).
    -- Los tramos anteriores (1-3, 4-9, 10-79) se acotan a 1, 4 y 10; los demás tramos se insertan arriba.
    UPDATE redemption_rules SET max_quantity=1, name='Excepcional · 1 plancha', 
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('1 plancha = 2 Spaghetti (1 plancha)'::text),true), updated_at=now()
    WHERE id='RR-EXC-P1' AND max_quantity IN (3);
    UPDATE redemption_rules SET max_quantity=4, name='Excepcional · 4 planchas', 
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('4 planchas = 8 Spaghetti (4 planchas)'::text),true), updated_at=now()
    WHERE id='RR-EXC-P4' AND max_quantity IN (9);
    UPDATE redemption_rules SET max_quantity=10, name='Excepcional · 10 planchas', 
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('10 planchas = 20 Spaghetti (10 planchas)'::text),true), updated_at=now()
    WHERE id='RR-EXC-P10' AND max_quantity IN (29,79);
    UPDATE redemption_rules SET max_quantity=1, name='Solo Avena · 1 plancha', 
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('1 plancha = 6 Avenas (1 plancha)'::text),true), updated_at=now()
    WHERE id='RR-SAV-P1' AND max_quantity IN (3);
    UPDATE redemption_rules SET max_quantity=4, name='Solo Avena · 4 planchas', 
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('4 planchas = 24 Avenas (4 planchas)'::text),true), updated_at=now()
    WHERE id='RR-SAV-P4' AND max_quantity IN (9);
    UPDATE redemption_rules SET max_quantity=10, name='Solo Avena · 10 planchas', 
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('10 planchas = 60 Avenas (10 planchas)'::text),true), updated_at=now()
    WHERE id='RR-SAV-P10' AND max_quantity IN (79);
    UPDATE redemption_rules SET max_quantity=10, name='Solo Avena · 10 planchas + Batea', 
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('10 planchas = 50 Avenas + 1 Batea (10 planchas)'::text),true), updated_at=now()
    WHERE id='RR-SAV-P10-B' AND max_quantity IN (79);

    -- 80 planchas exactas = dinámica de 80; desde 81 planchas = dinámica de 80 + dinámica de 10 (escalas *-81 / RR-ESC-007).
    UPDATE redemption_rules SET max_quantity=80, updated_at=now()
    WHERE id IN ('RR-ESC-006','RR-ESC-006-M','RR-ESC-006-B','RR-EXC-P80','RR-SAV-P80','RR-SAV-P80-B') AND max_quantity IS NULL;
    UPDATE redemption_rules SET name=replace(name,'80 planchas o más','80 planchas'),
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb(replace(COALESCE(data->>'description',''),'80 planchas o más','80 planchas')),true)
    WHERE id IN ('RR-EXC-P80','RR-SAV-P80','RR-SAV-P80-B') AND name LIKE '%80 planchas o más%';

    -- La escala RR-EXB-* pasa a llamarse Tradicional nueva (desde 25/11).
    UPDATE redemption_rules SET name=replace(name,'Excepcional Bateas','Tradicional nueva'), updated_at=now()
    WHERE id LIKE 'RR-EXB-%' AND name LIKE 'Excepcional Bateas%';
    -- Excepcional Spaghetti oficial (Spaghetti + Bateas por bloques): actualiza las escalas que aún tengan los valores anteriores.
    UPDATE redemption_rules SET items='{"BATEA":1}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('1 plancha = 1 Batea'::text),true), updated_at=now()
    WHERE id='RR-EXC-P1' AND items = '{"SPAGHETTI":2}'::jsonb;
    UPDATE redemption_rules SET items='{"BATEA":2}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('2 a 3 planchas = 2 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P2' AND items = '{"SPAGHETTI":4}'::jsonb;
    UPDATE redemption_rules SET items='{"SPAGHETTI":6,"BATEA":1}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('4 planchas = 6 Spaghetti + 1 Batea'::text),true), updated_at=now()
    WHERE id='RR-EXC-P4' AND items = '{"SPAGHETTI":8}'::jsonb;
    UPDATE redemption_rules SET items='{"SPAGHETTI":6,"BATEA":2}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('5 a 7 planchas = 6 Spaghetti + 2 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P5' AND items = '{"SPAGHETTI":10}'::jsonb;
    UPDATE redemption_rules SET items='{"SPAGHETTI":12,"BATEA":2}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('8 a 9 planchas = 12 Spaghetti + 2 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P8' AND items = '{"SPAGHETTI":16}'::jsonb;
    UPDATE redemption_rules SET items='{"SPAGHETTI":13,"BATEA":3}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('10 planchas = 13 Spaghetti + 3 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P10' AND items = '{"SPAGHETTI":20}'::jsonb;
    UPDATE redemption_rules SET items='{"SPAGHETTI":13,"BATEA":4}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('11 a 13 planchas = 13 Spaghetti + 4 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P11' AND items = '{"SPAGHETTI":22}'::jsonb;
    UPDATE redemption_rules SET items='{"SPAGHETTI":19,"BATEA":4}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('14 a 19 planchas = 19 Spaghetti + 4 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P14' AND items = '{"SPAGHETTI":28}'::jsonb;
    UPDATE redemption_rules SET items='{"SPAGHETTI":26,"BATEA":6}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('20 a 79 planchas = 26 Spaghetti + 6 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P20' AND items = '{"SPAGHETTI":40}'::jsonb;
    UPDATE redemption_rules SET items='{"SPAGHETTI":147,"BATEA":6}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('80 planchas = 147 Spaghetti + 6 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P80' AND items = '{"SPAGHETTI":140,"BATEA":4}'::jsonb;
    UPDATE redemption_rules SET items='{"SPAGHETTI":160,"BATEA":9}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('81 planchas o más = 160 Spaghetti + 9 Bateas'::text),true), updated_at=now()
    WHERE id='RR-EXC-P81' AND items = '{"SPAGHETTI":160,"BATEA":4}'::jsonb;
    -- Solo Avena oficial (Avena Clásica + Bateas): nuevos bloques; se quitan las variantes con Batea opcional.
    DELETE FROM redemption_rules WHERE id IN ('RR-SAV-P10-B','RR-SAV-P11-B','RR-SAV-P14-B','RR-SAV-P20-B','RR-SAV-P80-B','RR-SAV-P81-B');
    UPDATE redemption_rules SET items='{"BATEA":1}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('1 plancha = 1 Batea'::text),true), updated_at=now()
    WHERE id='RR-SAV-P1' AND items = '{"AVENA":6}'::jsonb;
    UPDATE redemption_rules SET items='{"BATEA":2}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('2 a 3 planchas = 2 Bateas'::text),true), updated_at=now()
    WHERE id='RR-SAV-P2' AND items = '{"AVENA":12}'::jsonb;
    UPDATE redemption_rules SET items='{"AVENA":18,"BATEA":1}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('4 planchas = 18 Avena + 1 Batea'::text),true), updated_at=now()
    WHERE id='RR-SAV-P4' AND items = '{"AVENA":24}'::jsonb;
    UPDATE redemption_rules SET items='{"AVENA":18,"BATEA":2}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('5 a 7 planchas = 18 Avena + 2 Bateas'::text),true), updated_at=now()
    WHERE id='RR-SAV-P5' AND items = '{"AVENA":30}'::jsonb;
    UPDATE redemption_rules SET items='{"AVENA":36,"BATEA":2}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('8 a 9 planchas = 36 Avena + 2 Bateas'::text),true), updated_at=now()
    WHERE id='RR-SAV-P8' AND items = '{"AVENA":48}'::jsonb;
    UPDATE redemption_rules SET items='{"AVENA":42,"BATEA":3}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('10 planchas = 42 Avena + 3 Bateas'::text),true), updated_at=now()
    WHERE id='RR-SAV-P10' AND items = '{"AVENA":60}'::jsonb;
    UPDATE redemption_rules SET items='{"AVENA":42,"BATEA":4}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('11 a 13 planchas = 42 Avena + 4 Bateas'::text),true), updated_at=now()
    WHERE id='RR-SAV-P11' AND items = '{"AVENA":66}'::jsonb;
    UPDATE redemption_rules SET items='{"AVENA":60,"BATEA":4}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('14 a 19 planchas = 60 Avena + 4 Bateas'::text),true), updated_at=now()
    WHERE id='RR-SAV-P14' AND items = '{"AVENA":84}'::jsonb;
    UPDATE redemption_rules SET items='{"AVENA":84,"BATEA":6}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('20 a 79 planchas = 84 Avena + 6 Bateas'::text),true), updated_at=now()
    WHERE id='RR-SAV-P20' AND items = '{"AVENA":120}'::jsonb;
    UPDATE redemption_rules SET items='{"AVENA":394,"BATEA":6}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('80 planchas = 394 Avena + 6 Bateas'::text),true), updated_at=now()
    WHERE id='RR-SAV-P80' AND items = '{"AVENA":432}'::jsonb;
    UPDATE redemption_rules SET items='{"AVENA":436,"BATEA":9}'::jsonb,
      data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('81 planchas o más = 436 Avena + 9 Bateas'::text),true), updated_at=now()
    WHERE id='RR-SAV-P81' AND items = '{"AVENA":492}'::jsonb;

    UPDATE redemption_rules
    SET min_exclusive=false, updated_at=now()
    WHERE id IN ('RR-ESC-006','RR-ESC-006-M','RR-ESC-006-B')
      AND min_exclusive=true;

    UPDATE redemption_rules
    SET min_quantity=1,
        max_quantity=2,
        min_exclusive=false,
        repeatable=true,
        step_quantity=1,
        eligible_skus=ARRAY[]::text[],
        items='{"AVENA":1}'::jsonb,
        data=jsonb_set(
          COALESCE(data,'{}'::jsonb),
          '{description}',
          to_jsonb('1 unidad = 1 Avena; 2 unidades = 2 Avenas; de 3 a 5 unidades ver Escala 2 · 3 a 5; no aplica a minis 80/85 g'::text),
          true
        ),
        updated_at=now()
    WHERE id='RR-ESC-002';

    -- Tradicional antigua (dic. 2026): bloque de 10 planchas pasa de 24 a 30 Avenas; los bloques
    -- combinados que lo incluyen suben igual (11-13 = 10+1, 14-19 = 10+4, 20-79 = 10+10, 81+ = 80+10).
    -- Solo se actualizan las filas que siguen con el valor anterior.
    UPDATE redemption_rules SET items=jsonb_set(items,'{AVENA}','30'::jsonb), updated_at=now()
    WHERE id IN ('RR-ESC-005','RR-ESC-005-M','RR-ESC-005-B') AND items->>'AVENA' = '24';
    UPDATE redemption_rules SET items=jsonb_set(items,'{AVENA}','33'::jsonb), updated_at=now()
    WHERE id IN ('RR-ESC-005-11-13','RR-ESC-005-11-13-M','RR-ESC-005-11-13-B') AND items->>'AVENA' = '27';
    UPDATE redemption_rules SET items=jsonb_set(items,'{AVENA}','42'::jsonb), updated_at=now()
    WHERE id IN ('RR-ESC-005-14-19','RR-ESC-005-14-19-M','RR-ESC-005-14-19-B') AND items->>'AVENA' = '36';
    UPDATE redemption_rules SET items=jsonb_set(items,'{AVENA}','60'::jsonb), updated_at=now()
    WHERE id IN ('RR-ESC-005-20-79','RR-ESC-005-20-79-M','RR-ESC-005-20-79-B') AND items->>'AVENA' = '48';
    UPDATE redemption_rules SET items=jsonb_set(items,'{AVENA}','174'::jsonb), updated_at=now()
    WHERE id IN ('RR-ESC-007','RR-ESC-007-M','RR-ESC-007-B') AND items->>'AVENA' = '168';

    -- Leche Cusco (dic. 2026): 80 planchas = 40 botellas (no 104); 81 o más = 40 + 14 = 54 (no 118).
    UPDATE redemption_rules
    SET items='{"LECHE":40}'::jsonb,
        data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('80 planchas = 40 botellas de leche'::text),true), updated_at=now()
    WHERE id='RR-LEC-P80' AND items='{"LECHE":104}'::jsonb;
    UPDATE redemption_rules
    SET items='{"LECHE":54}'::jsonb,
        data=jsonb_set(COALESCE(data,'{}'::jsonb),'{description}',to_jsonb('81 planchas o más = 54 botellas de leche (40 + 14)'::text),true), updated_at=now()
    WHERE id='RR-LEC-P81' AND items='{"LECHE":118}'::jsonb;

    CREATE INDEX IF NOT EXISTS idx_redemption_rules_active ON redemption_rules(status,priority);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_warehouses_name ON warehouses(upper(name));
    CREATE INDEX IF NOT EXISTS idx_warehouse_movements_warehouse_date ON warehouse_movements(warehouse_id,movement_date DESC);
    CREATE INDEX IF NOT EXISTS idx_transfers_source_date ON transfers(source_warehouse_id,transfer_date DESC);
    CREATE INDEX IF NOT EXISTS idx_transfers_destination_date ON transfers(destination_warehouse_id,transfer_date DESC);
    CREATE INDEX IF NOT EXISTS idx_trade_approvals_status_requested ON trade_approvals(status,requested_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(sale_date DESC);
    CREATE INDEX IF NOT EXISTS idx_sales_redemption_rule ON sales(redemption_rule_id);
    CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(event_date DESC);
    CREATE INDEX IF NOT EXISTS idx_tracking_promoter_date ON promoter_location_tracking(promoter_id,recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tracking_market_date ON promoter_location_tracking(market_id,recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tracking_event_date ON promoter_location_tracking(event_type,recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tracking_diag_promoter_date ON promoter_tracking_diagnostics(promoter_id,recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tracking_diag_event_date ON promoter_tracking_diagnostics(event_type,recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_movements_date ON inventory_movements(movement_date DESC);
    CREATE INDEX IF NOT EXISTS idx_closures_date ON session_closures(closure_date DESC);
    CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
    CREATE INDEX IF NOT EXISTS idx_sale_items_sku ON sale_items(sku);

    -- FK seguras: solo se crean y validan cuando la auditoría no encuentra huérfanos.
    -- Si existen datos históricos inconsistentes, el arranque continúa sin borrar ni alterar filas.
    DO $fk$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='clients_market_fk'
      ) AND NOT EXISTS (
        SELECT 1 FROM clients c LEFT JOIN markets m ON m.id=c.market_id
        WHERE c.market_id='' OR m.id IS NULL
      ) THEN
        ALTER TABLE clients ADD CONSTRAINT clients_market_fk
          FOREIGN KEY (market_id) REFERENCES markets(id) NOT VALID;
        ALTER TABLE clients VALIDATE CONSTRAINT clients_market_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='sales_promoter_fk'
      ) AND NOT EXISTS (
        SELECT 1 FROM sales s LEFT JOIN users u ON u.id=s.promoter_id
        WHERE s.promoter_id='' OR u.id IS NULL
      ) THEN
        ALTER TABLE sales ADD CONSTRAINT sales_promoter_fk
          FOREIGN KEY (promoter_id) REFERENCES users(id) NOT VALID;
        ALTER TABLE sales VALIDATE CONSTRAINT sales_promoter_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='sales_client_fk'
      ) AND NOT EXISTS (
        SELECT 1 FROM sales s LEFT JOIN clients c ON c.id=s.client_id
        WHERE s.client_id='' OR c.id IS NULL
      ) THEN
        ALTER TABLE sales ADD CONSTRAINT sales_client_fk
          FOREIGN KEY (client_id) REFERENCES clients(id) NOT VALID;
        ALTER TABLE sales VALIDATE CONSTRAINT sales_client_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='sales_market_fk'
      ) AND NOT EXISTS (
        SELECT 1 FROM sales s LEFT JOIN markets m ON m.id=s.market_id
        WHERE s.market_id='' OR m.id IS NULL
      ) THEN
        ALTER TABLE sales ADD CONSTRAINT sales_market_fk
          FOREIGN KEY (market_id) REFERENCES markets(id) NOT VALID;
        ALTER TABLE sales VALIDATE CONSTRAINT sales_market_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='sales_redemption_rule_fk'
      ) AND NOT EXISTS (
        SELECT 1
        FROM sales s
        LEFT JOIN redemption_rules r ON r.id=s.redemption_rule_id
        WHERE s.redemption_rule_id IS NOT NULL AND r.id IS NULL
      ) THEN
        ALTER TABLE sales ADD CONSTRAINT sales_redemption_rule_fk
          FOREIGN KEY (redemption_rule_id) REFERENCES redemption_rules(id)
          ON UPDATE CASCADE ON DELETE SET NULL NOT VALID;
        ALTER TABLE sales VALIDATE CONSTRAINT sales_redemption_rule_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='sale_items_sale_fk'
      ) AND NOT EXISTS (
        SELECT 1 FROM sale_items si LEFT JOIN sales s ON s.id=si.sale_id
        WHERE s.id IS NULL
      ) THEN
        ALTER TABLE sale_items ADD CONSTRAINT sale_items_sale_fk
          FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE NOT VALID;
        ALTER TABLE sale_items VALIDATE CONSTRAINT sale_items_sale_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='sale_items_sku_fk'
      ) AND NOT EXISTS (
        SELECT 1 FROM sale_items si LEFT JOIN product_prices p ON p.sku=si.sku
        WHERE p.sku IS NULL
      ) THEN
        ALTER TABLE sale_items ADD CONSTRAINT sale_items_sku_fk
          FOREIGN KEY (sku) REFERENCES product_prices(sku)
          ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
        ALTER TABLE sale_items VALIDATE CONSTRAINT sale_items_sku_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='attendance_promoter_fk'
      ) AND NOT EXISTS (
        SELECT 1 FROM attendance a LEFT JOIN users u ON u.id=a.promoter_id
        WHERE a.promoter_id='' OR u.id IS NULL
      ) THEN
        ALTER TABLE attendance ADD CONSTRAINT attendance_promoter_fk
          FOREIGN KEY (promoter_id) REFERENCES users(id) NOT VALID;
        ALTER TABLE attendance VALIDATE CONSTRAINT attendance_promoter_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='attendance_client_fk'
      ) AND NOT EXISTS (
        SELECT 1 FROM attendance a LEFT JOIN clients c ON c.id=a.client_id
        WHERE a.client_id='' OR c.id IS NULL
      ) THEN
        ALTER TABLE attendance ADD CONSTRAINT attendance_client_fk
          FOREIGN KEY (client_id) REFERENCES clients(id) NOT VALID;
        ALTER TABLE attendance VALIDATE CONSTRAINT attendance_client_fk;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname='attendance_market_fk'
      ) AND NOT EXISTS (
        SELECT 1 FROM attendance a LEFT JOIN markets m ON m.id=a.market_id
        WHERE a.market_id='' OR m.id IS NULL
      ) THEN
        ALTER TABLE attendance ADD CONSTRAINT attendance_market_fk
          FOREIGN KEY (market_id) REFERENCES markets(id) NOT VALID;
        ALTER TABLE attendance VALIDATE CONSTRAINT attendance_market_fk;
      END IF;
    END $fk$;
  `);
}

/**
 * Índices de rendimiento para el feed incremental, tombstones y consultas por promotor.
 *
 * - Solo agregan índices: no modifican, borran ni migran filas.
 * - CONCURRENTLY no bloquea lecturas ni escrituras; por eso cada índice va en su
 *   propia sentencia (no puede ejecutarse dentro de una transacción).
 * - Se ejecuta después de que el servidor ya atiende peticiones, para no demorar el arranque.
 * - Si un intento anterior quedó INVÁLIDO (p. ej. reinicio a mitad de la creación),
 *   se elimina únicamente ese índice inválido y se vuelve a crear. Ningún dato se toca.
 */
const performanceIndexes: Array<{ name: string; definition: string }> = [
  { name: "idx_sales_updated_at", definition: "ON sales(updated_at)" },
  { name: "idx_attendance_updated_at", definition: "ON attendance(updated_at)" },
  { name: "idx_movements_updated_at", definition: "ON inventory_movements(updated_at)" },
  { name: "idx_tombstones_deleted_at", definition: "ON app_storage_tombstones(deleted_at)" },
  { name: "idx_attendance_promoter_date", definition: "ON attendance(promoter_id,event_date DESC)" },
  { name: "idx_attendance_date_promoter_market", definition: "ON attendance(event_date,promoter_id,market_id)" },
  { name: "idx_sales_promoter_date", definition: "ON sales(promoter_id,sale_date DESC)" },
];

export async function ensurePerformanceIndexes(
  log: (message: string, error?: unknown) => void = (message, error) =>
    error ? console.error(message, error) : console.info(message),
) {
  for (const index of performanceIndexes) {
    try {
      const existing = await pool.query(
        `SELECT i.indisvalid AS valid
           FROM pg_class c JOIN pg_index i ON i.indexrelid=c.oid
          WHERE c.relname=$1 AND c.relkind='i' LIMIT 1`,
        [index.name],
      );
      if (existing.rows[0]?.valid === true) continue;
      if (existing.rows.length) {
        await pool.query(`DROP INDEX CONCURRENTLY IF EXISTS ${index.name}`);
      }
      await pool.query(
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index.name} ${index.definition}`,
      );
      log(`Índice de rendimiento listo: ${index.name}`);
    } catch (error) {
      // Un índice faltante solo afecta velocidad; nunca debe detener la app.
      log(`No se pudo crear el índice ${index.name}`, error);
    }
  }
}
