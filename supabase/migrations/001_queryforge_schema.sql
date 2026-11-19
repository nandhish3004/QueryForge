-- ============================================================================
-- QueryForge — Adversarial & Self-Healing Cost-Based Query Optimizer Workbench
-- Migration 001: catalog + demo session + benchmark telemetry schema
-- ----------------------------------------------------------------------------
-- Target: Supabase / PostgreSQL 15+
--   * RLS on every table: world-readable catalog, anon/authenticated inserts so a
--     shared demo session can persist a plan without a service-role key.
--   * No UPDATE / DELETE policies: forged plans and benchmark rows are immutable
--     evidence, which keeps the leaderboard honest.
--   * tables_json mirrors src/lib/optimizer/engine.ts byte-for-byte (row counts,
--     page counts, indexes, 10-bucket histograms, MCV lists, correlation edges).
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. catalog_schemas
-- ---------------------------------------------------------------------------
create table if not exists public.catalog_schemas (
  id          uuid primary key default gen_random_uuid(),
  name        text        not null unique,
  description text        not null default '',
  tables_json jsonb       not null,
  created_at  timestamptz not null default now(),

  constraint catalog_schemas_name_len      check (char_length(name) between 3 and 120),
  constraint catalog_schemas_tables_shape  check (jsonb_typeof(tables_json -> 'tables') = 'array'),
  constraint catalog_schemas_tables_nonempty check (jsonb_array_length(tables_json -> 'tables') > 0)
);

comment on table  public.catalog_schemas is
  'Benchmark catalogs. tables_json = {benchmark, page_size_bytes, tables[], correlations[]}.';
comment on column public.catalog_schemas.tables_json is
  'Per-table rows, avg_row_bytes, page_count, indexes, 10-bucket histograms and MCV lists.';

create index if not exists catalog_schemas_created_at_idx
  on public.catalog_schemas (created_at desc);

-- ---------------------------------------------------------------------------
-- 2. forged_sessions
-- ---------------------------------------------------------------------------
create table if not exists public.forged_sessions (
  id                 uuid primary key default gen_random_uuid(),
  title              text        not null,
  sql_query          text        not null,
  schema_id          uuid        references public.catalog_schemas (id) on delete set null,
  work_mem_mb        integer     not null,
  zipf_skew          numeric(3,2) not null,
  naive_cost         numeric(14,3) not null,
  forged_cost        numeric(14,3) not null,
  q_error            numeric(12,2) not null,
  dp_states_explored integer     not null default 0,
  plan_snapshot_json jsonb       not null default '{}'::jsonb,
  created_at         timestamptz not null default now(),

  constraint forged_sessions_title_len     check (char_length(title) between 1 and 160),
  constraint forged_sessions_sql_len       check (char_length(sql_query) between 1 and 20000),
  constraint forged_sessions_work_mem_rng  check (work_mem_mb between 4 and 512),
  constraint forged_sessions_zipf_rng      check (zipf_skew >= 0.0 and zipf_skew <= 2.0),
  constraint forged_sessions_costs_positive check (naive_cost >= 0 and forged_cost >= 0),
  constraint forged_sessions_q_error_range check (q_error >= 1.0),
  constraint forged_sessions_dp_states     check (dp_states_explored >= 0),
  constraint forged_sessions_snapshot_shape check (jsonb_typeof(plan_snapshot_json) = 'object')
);

comment on table  public.forged_sessions is
  'One immutable row per forged plan: inputs, winning costs, q-error and the full 5-stage snapshot.';
comment on column public.forged_sessions.q_error is
  'max(estimate, actual) / min(estimate, actual) for the naive estimator, always >= 1.';

create index if not exists forged_sessions_created_at_idx on public.forged_sessions (created_at desc);
create index if not exists forged_sessions_schema_id_idx  on public.forged_sessions (schema_id);
create index if not exists forged_sessions_speedup_idx
  on public.forged_sessions ((naive_cost / nullif(forged_cost, 0)) desc);

-- ---------------------------------------------------------------------------
-- 3. benchmark_runs
-- ---------------------------------------------------------------------------
create table if not exists public.benchmark_runs (
  id                uuid primary key default gen_random_uuid(),
  query_name        text         not null,
  naive_latency_ms  numeric(12,2) not null,
  forged_latency_ms numeric(12,2) not null,
  memory_saved_pct  numeric(5,2)  not null default 0,
  created_at        timestamptz   not null default now(),

  constraint benchmark_runs_name_len     check (char_length(query_name) between 1 and 160),
  constraint benchmark_runs_latency_pos  check (naive_latency_ms >= 0 and forged_latency_ms >= 0),
  constraint benchmark_runs_memory_range check (memory_saved_pct >= 0 and memory_saved_pct <= 100)
);

comment on table public.benchmark_runs is
  'Aggregated head-to-head telemetry used by the workbench scorecard and share cards.';

create index if not exists benchmark_runs_created_at_idx on public.benchmark_runs (created_at desc);
create index if not exists benchmark_runs_query_name_idx  on public.benchmark_runs (query_name);

-- ---------------------------------------------------------------------------
-- 4. Row Level Security
-- ---------------------------------------------------------------------------
alter table public.catalog_schemas  enable row level security;
alter table public.forged_sessions  enable row level security;
alter table public.benchmark_runs  enable row level security;

alter table public.catalog_schemas  force row level security;
alter table public.forged_sessions  force row level security;
alter table public.benchmark_runs  force row level security;

-- Catalog: readable by everyone, seedable by the demo role.
drop policy if exists catalog_schemas_public_read on public.catalog_schemas;
create policy catalog_schemas_public_read
  on public.catalog_schemas for select
  to anon, authenticated
  using (true);

drop policy if exists catalog_schemas_demo_insert on public.catalog_schemas;
create policy catalog_schemas_demo_insert
  on public.catalog_schemas for insert
  to anon, authenticated
  with check (true);

-- Sessions: public read so a shared link resolves; insert-only for demo sessions.
drop policy if exists forged_sessions_public_read on public.forged_sessions;
create policy forged_sessions_public_read
  on public.forged_sessions for select
  to anon, authenticated
  using (true);

drop policy if exists forged_sessions_demo_insert on public.forged_sessions;
create policy forged_sessions_demo_insert
  on public.forged_sessions for insert
  to anon, authenticated
  with check (
    char_length(sql_query) between 1 and 20000
    and work_mem_mb between 4 and 512
    and zipf_skew >= 0.0 and zipf_skew <= 2.0
  );

-- Benchmark telemetry: same posture.
drop policy if exists benchmark_runs_public_read on public.benchmark_runs;
create policy benchmark_runs_public_read
  on public.benchmark_runs for select
  to anon, authenticated
  using (true);

drop policy if exists benchmark_runs_demo_insert on public.benchmark_runs;
create policy benchmark_runs_demo_insert
  on public.benchmark_runs for insert
  to anon, authenticated
  with check (
    naive_latency_ms >= 0
    and forged_latency_ms >= 0
    and memory_saved_pct between 0 and 100
  );

-- Explicit grants (Supabase roles already exist; this keeps local resets working).
grant usage on schema public to anon, authenticated;
grant select, insert on public.catalog_schemas  to anon, authenticated;
grant select, insert on public.forged_sessions  to anon, authenticated;
grant select, insert on public.benchmark_runs  to anon, authenticated;


-- ---------------------------------------------------------------------------
-- 5. Seed: two adversarial benchmark catalogs
-- ---------------------------------------------------------------------------
insert into public.catalog_schemas (name, description, tables_json)
values (
  'IMDb Join Order Benchmark (Skewed)',
  '113k real IMDb join-order queries over 21 tables. Heavy value skew (blockbuster titles), strong attribute correlation between production_year, kind_id and info_type_id, and hot-key fanout on movie_id joins — the classic adversarial workload for independence assumptions.',
  $qf${
  "benchmark": "JOB / IMDb 2013 snapshot",
  "page_size_bytes": 8192,
  "table_count": 10,
  "correlations": [
    {
      "left": "title.production_year",
      "right": "title.kind_id",
      "rho": 0.58,
      "fanout_skew": 1
    },
    {
      "left": "title.production_year",
      "right": "movie_info_idx.info_type_id",
      "rho": -0.19,
      "fanout_skew": 1
    },
    {
      "left": "title.production_year",
      "right": "company_name.country_code",
      "rho": 0.37,
      "fanout_skew": 1
    },
    {
      "left": "movie_companies.movie_id",
      "right": "title.id",
      "rho": 0.31,
      "fanout_skew": 5.4
    },
    {
      "left": "movie_info_idx.movie_id",
      "right": "title.id",
      "rho": 0.24,
      "fanout_skew": 3.1
    },
    {
      "left": "cast_info.movie_id",
      "right": "title.id",
      "rho": 0.28,
      "fanout_skew": 6.2
    },
    {
      "left": "movie_keyword.movie_id",
      "right": "title.id",
      "rho": 0.22,
      "fanout_skew": 4.7
    },
    {
      "left": "cast_info.person_id",
      "right": "name.id",
      "rho": 0.15,
      "fanout_skew": 2.4
    },
    {
      "left": "movie_companies.company_id",
      "right": "company_name.id",
      "rho": 0.18,
      "fanout_skew": 3.8
    }
  ],
  "tables": [
    {
      "name": "title",
      "rows": 2528312,
      "avg_row_bytes": 130,
      "page_count": 40123,
      "indexes": [
        "title_pkey (id)",
        "title_kind_id_production_year_idx (kind_id, production_year)",
        "title_production_year_idx (production_year)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 2528312,
          "indexed": true
        },
        {
          "name": "title",
          "type": "text",
          "distinct": 2411200,
          "indexed": false
        },
        {
          "name": "imdb_index",
          "type": "text",
          "distinct": 26,
          "indexed": false
        },
        {
          "name": "production_year",
          "type": "int",
          "distinct": 133,
          "indexed": true,
          "histogram": {
            "bucket_count": 10,
            "bounds": [
              [
                1874,
                1889.1
              ],
              [
                1889.1,
                1904.2
              ],
              [
                1904.2,
                1919.3
              ],
              [
                1919.3,
                1934.4
              ],
              [
                1934.4,
                1949.5
              ],
              [
                1949.5,
                1964.6
              ],
              [
                1964.6,
                1979.7
              ],
              [
                1979.7,
                1994.8
              ],
              [
                1994.8,
                2009.9
              ],
              [
                2009.9,
                2025
              ]
            ],
            "frequencies": [
              0.003,
              0.006,
              0.012,
              0.022,
              0.033,
              0.048,
              0.095,
              0.132,
              0.271,
              0.378
            ]
          }
        },
        {
          "name": "kind_id",
          "type": "int",
          "distinct": 7,
          "indexed": true,
          "histogram": {
            "bucket_count": 10,
            "bounds": [
              [
                1,
                1.6
              ],
              [
                1.6,
                2.2
              ],
              [
                2.2,
                2.8
              ],
              [
                2.8,
                3.4
              ],
              [
                3.4,
                4
              ],
              [
                4,
                4.6
              ],
              [
                4.6,
                5.2
              ],
              [
                5.2,
                5.8
              ],
              [
                5.8,
                6.4
              ],
              [
                6.4,
                7
              ]
            ],
            "frequencies": [
              0.7,
              0.12,
              0.02,
              0.03,
              0.06,
              0.003,
              0.02,
              0.01,
              0.02,
              0.017
            ]
          },
          "mcvs": [
            {
              "value": "1",
              "frequency": 0.78
            },
            {
              "value": "2",
              "frequency": 0.08
            }
          ]
        },
        {
          "name": "episode_nr",
          "type": "int",
          "distinct": 100,
          "indexed": false
        }
      ]
    },
    {
      "name": "movie_info_idx",
      "rows": 1380035,
      "avg_row_bytes": 64,
      "page_count": 10782,
      "indexes": [
        "movie_info_idx_pkey (id)",
        "mi_idx_movie_id_info_type_id_idx (movie_id, info_type_id)",
        "mi_idx_info_type_id_idx (info_type_id)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 1380035,
          "indexed": true
        },
        {
          "name": "movie_id",
          "type": "int",
          "distinct": 1300000,
          "indexed": true
        },
        {
          "name": "info_type_id",
          "type": "int",
          "distinct": 113,
          "indexed": true,
          "histogram": {
            "bucket_count": 10,
            "bounds": [
              [
                1,
                12.2
              ],
              [
                12.2,
                23.4
              ],
              [
                23.4,
                34.6
              ],
              [
                34.6,
                45.8
              ],
              [
                45.8,
                57
              ],
              [
                57,
                68.2
              ],
              [
                68.2,
                79.4
              ],
              [
                79.4,
                90.6
              ],
              [
                90.6,
                101.8
              ],
              [
                101.8,
                113
              ]
            ],
            "frequencies": [
              0.16,
              0.14,
              0.12,
              0.1,
              0.08,
              0.07,
              0.06,
              0.09,
              0.1,
              0.08
            ]
          },
          "mcvs": [
            {
              "value": "112",
              "frequency": 0.11
            },
            {
              "value": "105",
              "frequency": 0.09
            },
            {
              "value": "104",
              "frequency": 0.02
            }
          ]
        },
        {
          "name": "info",
          "type": "text",
          "distinct": 1180000,
          "indexed": false
        }
      ]
    },
    {
      "name": "movie_companies",
      "rows": 2609129,
      "avg_row_bytes": 72,
      "page_count": 22932,
      "indexes": [
        "movie_companies_pkey (id)",
        "mc_movie_id_company_id_idx (movie_id, company_id)",
        "mc_company_id_idx (company_id)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 2609129,
          "indexed": true
        },
        {
          "name": "movie_id",
          "type": "int",
          "distinct": 2500000,
          "indexed": true
        },
        {
          "name": "company_id",
          "type": "int",
          "distinct": 200000,
          "indexed": true
        },
        {
          "name": "company_type_id",
          "type": "int",
          "distinct": 4,
          "indexed": true
        },
        {
          "name": "note",
          "type": "text",
          "distinct": 100,
          "indexed": false
        }
      ]
    },
    {
      "name": "company_name",
      "rows": 234997,
      "avg_row_bytes": 84,
      "page_count": 2410,
      "indexes": [
        "company_name_pkey (id)",
        "company_name_country_code_idx (country_code)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 234997,
          "indexed": true
        },
        {
          "name": "name",
          "type": "text",
          "distinct": 234997,
          "indexed": false
        },
        {
          "name": "country_code",
          "type": "text",
          "distinct": 40,
          "indexed": true,
          "mcvs": [
            {
              "value": "[us]",
              "frequency": 0.42
            },
            {
              "value": "[gb]",
              "frequency": 0.09
            }
          ]
        },
        {
          "name": "imdb_id",
          "type": "int",
          "distinct": 234997,
          "indexed": false
        }
      ]
    },
    {
      "name": "cast_info",
      "rows": 36244302,
      "avg_row_bytes": 56,
      "page_count": 247764,
      "indexes": [
        "cast_info_pkey (id)",
        "cast_info_movie_id_idx (movie_id)",
        "cast_info_person_id_idx (person_id)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 36244302,
          "indexed": true
        },
        {
          "name": "movie_id",
          "type": "int",
          "distinct": 2528312,
          "indexed": true
        },
        {
          "name": "person_id",
          "type": "int",
          "distinct": 4167441,
          "indexed": true
        },
        {
          "name": "role_id",
          "type": "int",
          "distinct": 12,
          "indexed": false
        },
        {
          "name": "note",
          "type": "text",
          "distinct": 1000,
          "indexed": false
        }
      ]
    },
    {
      "name": "name",
      "rows": 4167441,
      "avg_row_bytes": 106,
      "page_count": 53925,
      "indexes": [
        "name_pkey (id)",
        "name_name_idx (name)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 4167441,
          "indexed": true
        },
        {
          "name": "name",
          "type": "text",
          "distinct": 4167441,
          "indexed": false
        },
        {
          "name": "gender",
          "type": "text",
          "distinct": 3,
          "indexed": false
        },
        {
          "name": "imdb_index",
          "type": "text",
          "distinct": 26,
          "indexed": false
        }
      ]
    },
    {
      "name": "movie_keyword",
      "rows": 4523930,
      "avg_row_bytes": 40,
      "page_count": 22090,
      "indexes": [
        "movie_keyword_pkey (id)",
        "mk_movie_id_keyword_id_idx (movie_id, keyword_id)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 4523930,
          "indexed": true
        },
        {
          "name": "movie_id",
          "type": "int",
          "distinct": 2528312,
          "indexed": true
        },
        {
          "name": "keyword_id",
          "type": "int",
          "distinct": 134170,
          "indexed": true
        }
      ]
    },
    {
      "name": "keyword",
      "rows": 134170,
      "avg_row_bytes": 40,
      "page_count": 656,
      "indexes": [
        "keyword_pkey (id)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 134170,
          "indexed": true
        },
        {
          "name": "keyword",
          "type": "text",
          "distinct": 134170,
          "indexed": false
        }
      ]
    },
    {
      "name": "movie_info",
      "rows": 14835720,
      "avg_row_bytes": 80,
      "page_count": 144881,
      "indexes": [
        "movie_info_pkey (id)",
        "mi_movie_id_idx (movie_id)",
        "mi_info_type_id_idx (info_type_id)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 14835720,
          "indexed": true
        },
        {
          "name": "movie_id",
          "type": "int",
          "distinct": 2528312,
          "indexed": true
        },
        {
          "name": "info_type_id",
          "type": "int",
          "distinct": 113,
          "indexed": true
        },
        {
          "name": "info",
          "type": "text",
          "distinct": 100000,
          "indexed": false
        }
      ]
    },
    {
      "name": "aka_name",
      "rows": 901343,
      "avg_row_bytes": 70,
      "page_count": 7702,
      "indexes": [
        "aka_name_pkey (id)",
        "aka_name_person_id_idx (person_id)"
      ],
      "columns": [
        {
          "name": "id",
          "type": "int",
          "distinct": 901343,
          "indexed": true
        },
        {
          "name": "person_id",
          "type": "int",
          "distinct": 4167441,
          "indexed": true
        },
        {
          "name": "name",
          "type": "text",
          "distinct": 901343,
          "indexed": false
        }
      ]
    }
  ]
}$qf$::jsonb
)
on conflict (name) do nothing;

insert into public.catalog_schemas (name, description, tables_json)
values (
  'TPC-H Enterprise Warehouse',
  '6.0M lineitem rows at scale factor 1. Nearly uniform value distributions and low attribute correlation, so cardinality estimation is benign — the fragility lives in physical planning: a 4 MiB work_mem turns a 1.5M-row hash build into a disk-spill cascade.',
  $qf${
  "benchmark": "TPC-H SF1",
  "page_size_bytes": 8192,
  "table_count": 8,
  "correlations": [
    {
      "left": "orders.orderdate",
      "right": "customer.mktsegment",
      "rho": 0.05,
      "fanout_skew": 1
    },
    {
      "left": "lineitem.shipdate",
      "right": "orders.orderdate",
      "rho": 0.12,
      "fanout_skew": 1
    },
    {
      "left": "lineitem.orderkey",
      "right": "orders.orderkey",
      "rho": 0.02,
      "fanout_skew": 1.12
    },
    {
      "left": "lineitem.suppkey",
      "right": "supplier.suppkey",
      "rho": 0.02,
      "fanout_skew": 1.05
    },
    {
      "left": "partsupp.partkey",
      "right": "part.partkey",
      "rho": 0.03,
      "fanout_skew": 1.3
    },
    {
      "left": "orders.custkey",
      "right": "customer.custkey",
      "rho": 0.02,
      "fanout_skew": 1.08
    }
  ],
  "tables": [
    {
      "name": "lineitem",
      "rows": 6001215,
      "avg_row_bytes": 128,
      "page_count": 93769,
      "indexes": [
        "lineitem_pkey (orderkey, linenumber)",
        "lineitem_orderkey_idx (orderkey)",
        "lineitem_partkey_suppkey_idx (partkey, suppkey)"
      ],
      "columns": [
        {
          "name": "orderkey",
          "type": "int",
          "distinct": 1500000,
          "indexed": true
        },
        {
          "name": "partkey",
          "type": "int",
          "distinct": 200000,
          "indexed": true
        },
        {
          "name": "suppkey",
          "type": "int",
          "distinct": 10000,
          "indexed": true
        },
        {
          "name": "linenumber",
          "type": "int",
          "distinct": 7,
          "indexed": false
        },
        {
          "name": "quantity",
          "type": "int",
          "distinct": 50,
          "indexed": false
        },
        {
          "name": "extendedprice",
          "type": "int",
          "distinct": 1000000,
          "indexed": false
        },
        {
          "name": "discount",
          "type": "int",
          "distinct": 11,
          "indexed": false
        },
        {
          "name": "tax",
          "type": "int",
          "distinct": 9,
          "indexed": false
        },
        {
          "name": "returnflag",
          "type": "text",
          "distinct": 3,
          "indexed": false,
          "mcvs": [
            {
              "value": "N",
              "frequency": 0.5
            },
            {
              "value": "R",
              "frequency": 0.25
            }
          ]
        },
        {
          "name": "linestatus",
          "type": "text",
          "distinct": 2,
          "indexed": false
        },
        {
          "name": "shipdate",
          "type": "date",
          "distinct": 2526,
          "indexed": true,
          "histogram": {
            "bucket_count": 10,
            "bounds": [
              [
                1992,
                1992.7
              ],
              [
                1992.7,
                1993.4
              ],
              [
                1993.4,
                1994.1
              ],
              [
                1994.1,
                1994.8
              ],
              [
                1994.8,
                1995.5
              ],
              [
                1995.5,
                1996.2
              ],
              [
                1996.2,
                1996.9
              ],
              [
                1996.9,
                1997.6
              ],
              [
                1997.6,
                1998.3
              ],
              [
                1998.3,
                1999
              ]
            ],
            "frequencies": [
              0.098,
              0.101,
              0.1,
              0.099,
              0.102,
              0.1,
              0.101,
              0.099,
              0.1,
              0.1
            ]
          }
        },
        {
          "name": "shipmode",
          "type": "text",
          "distinct": 7,
          "indexed": false
        }
      ]
    },
    {
      "name": "orders",
      "rows": 1500000,
      "avg_row_bytes": 112,
      "page_count": 20508,
      "indexes": [
        "orders_pkey (orderkey)",
        "orders_custkey_idx (custkey)",
        "orders_orderdate_idx (orderdate)"
      ],
      "columns": [
        {
          "name": "orderkey",
          "type": "int",
          "distinct": 1500000,
          "indexed": true
        },
        {
          "name": "custkey",
          "type": "int",
          "distinct": 150000,
          "indexed": true
        },
        {
          "name": "orderstatus",
          "type": "text",
          "distinct": 3,
          "indexed": false,
          "mcvs": [
            {
              "value": "O",
              "frequency": 0.35
            },
            {
              "value": "F",
              "frequency": 0.33
            }
          ]
        },
        {
          "name": "totalprice",
          "type": "int",
          "distinct": 1000000,
          "indexed": false
        },
        {
          "name": "orderdate",
          "type": "date",
          "distinct": 2406,
          "indexed": true,
          "histogram": {
            "bucket_count": 10,
            "bounds": [
              [
                1992,
                1992.7
              ],
              [
                1992.7,
                1993.4
              ],
              [
                1993.4,
                1994.1
              ],
              [
                1994.1,
                1994.8
              ],
              [
                1994.8,
                1995.5
              ],
              [
                1995.5,
                1996.2
              ],
              [
                1996.2,
                1996.9
              ],
              [
                1996.9,
                1997.6
              ],
              [
                1997.6,
                1998.3
              ],
              [
                1998.3,
                1999
              ]
            ],
            "frequencies": [
              0.1,
              0.1,
              0.1,
              0.1,
              0.1,
              0.1,
              0.1,
              0.1,
              0.1,
              0.1
            ]
          }
        },
        {
          "name": "orderpriority",
          "type": "text",
          "distinct": 5,
          "indexed": false
        },
        {
          "name": "clerk",
          "type": "text",
          "distinct": 1000,
          "indexed": false
        },
        {
          "name": "shippriority",
          "type": "int",
          "distinct": 1,
          "indexed": false
        }
      ]
    },
    {
      "name": "customer",
      "rows": 150000,
      "avg_row_bytes": 178,
      "page_count": 3260,
      "indexes": [
        "customer_pkey (custkey)",
        "customer_nationkey_idx (nationkey)"
      ],
      "columns": [
        {
          "name": "custkey",
          "type": "int",
          "distinct": 150000,
          "indexed": true
        },
        {
          "name": "name",
          "type": "text",
          "distinct": 150000,
          "indexed": false
        },
        {
          "name": "nationkey",
          "type": "int",
          "distinct": 25,
          "indexed": true
        },
        {
          "name": "acctbal",
          "type": "int",
          "distinct": 120000,
          "indexed": false
        },
        {
          "name": "mktsegment",
          "type": "text",
          "distinct": 5,
          "indexed": false,
          "mcvs": [
            {
              "value": "BUILDING",
              "frequency": 0.21
            },
            {
              "value": "AUTOMOBILE",
              "frequency": 0.2
            }
          ]
        },
        {
          "name": "comment",
          "type": "text",
          "distinct": 100000,
          "indexed": false
        }
      ]
    },
    {
      "name": "part",
      "rows": 200000,
      "avg_row_bytes": 118,
      "page_count": 2881,
      "indexes": [
        "part_pkey (partkey)"
      ],
      "columns": [
        {
          "name": "partkey",
          "type": "int",
          "distinct": 200000,
          "indexed": true
        },
        {
          "name": "name",
          "type": "text",
          "distinct": 200000,
          "indexed": false
        },
        {
          "name": "mfgr",
          "type": "text",
          "distinct": 5,
          "indexed": false
        },
        {
          "name": "brand",
          "type": "text",
          "distinct": 25,
          "indexed": false
        },
        {
          "name": "type",
          "type": "text",
          "distinct": 150,
          "indexed": false
        },
        {
          "name": "size",
          "type": "int",
          "distinct": 50,
          "indexed": false
        },
        {
          "name": "retailprice",
          "type": "int",
          "distinct": 20000,
          "indexed": false
        }
      ]
    },
    {
      "name": "partsupp",
      "rows": 800000,
      "avg_row_bytes": 118,
      "page_count": 11524,
      "indexes": [
        "partsupp_pkey (partkey, suppkey)",
        "partsupp_suppkey_idx (suppkey)"
      ],
      "columns": [
        {
          "name": "partkey",
          "type": "int",
          "distinct": 200000,
          "indexed": true
        },
        {
          "name": "suppkey",
          "type": "int",
          "distinct": 10000,
          "indexed": true
        },
        {
          "name": "availqty",
          "type": "int",
          "distinct": 10000,
          "indexed": false
        },
        {
          "name": "supplycost",
          "type": "int",
          "distinct": 100000,
          "indexed": false
        }
      ]
    },
    {
      "name": "supplier",
      "rows": 10000,
      "avg_row_bytes": 158,
      "page_count": 193,
      "indexes": [
        "supplier_pkey (suppkey)",
        "supplier_nationkey_idx (nationkey)"
      ],
      "columns": [
        {
          "name": "suppkey",
          "type": "int",
          "distinct": 10000,
          "indexed": true
        },
        {
          "name": "name",
          "type": "text",
          "distinct": 10000,
          "indexed": false
        },
        {
          "name": "nationkey",
          "type": "int",
          "distinct": 25,
          "indexed": true
        },
        {
          "name": "acctbal",
          "type": "int",
          "distinct": 9000,
          "indexed": false
        }
      ]
    },
    {
      "name": "nation",
      "rows": 25,
      "avg_row_bytes": 128,
      "page_count": 1,
      "indexes": [
        "nation_pkey (nationkey)"
      ],
      "columns": [
        {
          "name": "nationkey",
          "type": "int",
          "distinct": 25,
          "indexed": true
        },
        {
          "name": "name",
          "type": "text",
          "distinct": 25,
          "indexed": false
        },
        {
          "name": "regionkey",
          "type": "int",
          "distinct": 5,
          "indexed": true,
          "mcvs": [
            {
              "value": "1",
              "frequency": 0.22
            }
          ]
        }
      ]
    },
    {
      "name": "region",
      "rows": 5,
      "avg_row_bytes": 100,
      "page_count": 1,
      "indexes": [
        "region_pkey (regionkey)"
      ],
      "columns": [
        {
          "name": "regionkey",
          "type": "int",
          "distinct": 5,
          "indexed": true,
          "mcvs": [
            {
              "value": "1",
              "frequency": 0.22
            }
          ]
        },
        {
          "name": "name",
          "type": "text",
          "distinct": 5,
          "indexed": false
        }
      ]
    }
  ]
}$qf$::jsonb
)
on conflict (name) do nothing;

-- ---------------------------------------------------------------------------
-- 6. Sanity checks (fail loudly if the seed shape drifts)
-- ---------------------------------------------------------------------------
do $$
declare
  schema_count integer;
  bad_shape    integer;
begin
  select count(*) into schema_count from public.catalog_schemas;
  if schema_count < 2 then
    raise exception 'expected at least 2 seeded catalog schemas, found %', schema_count;
  end if;

  select count(*) into bad_shape
  from public.catalog_schemas
  where jsonb_array_length(tables_json -> 'tables') = 0;
  if bad_shape > 0 then
    raise exception '% catalog schema(s) have an empty table list', bad_shape;
  end if;
end
$$;
