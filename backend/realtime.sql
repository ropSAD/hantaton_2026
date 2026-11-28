-- Real-time collection from SmartTransport. Idempotent: applied by operational.migrate() on every start.
-- Routes may have more than two subroutes (variants); direction is the stable index of a subroute.
ALTER TABLE route_stops DROP CONSTRAINT IF EXISTS route_stops_direction_check;
ALTER TABLE vehicles DROP CONSTRAINT IF EXISTS vehicles_direction_check;
ALTER TABLE gps_points DROP CONSTRAINT IF EXISTS gps_points_direction_check;

ALTER TABLE routes ADD COLUMN IF NOT EXISTS external_id integer, ADD COLUMN IF NOT EXISTS number text,
  ADD COLUMN IF NOT EXISTS from_station text, ADD COLUMN IF NOT EXISTS to_station text,
  ADD COLUMN IF NOT EXISTS company text, ADD COLUMN IF NOT EXISTS route_type integer,
  ADD COLUMN IF NOT EXISTS synced_at timestamptz;
ALTER TABLE stops ADD COLUMN IF NOT EXISTS external_id integer, ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS azimuth integer;
CREATE TABLE IF NOT EXISTS subroutes (
  route_id text NOT NULL REFERENCES routes, direction smallint NOT NULL, external_id integer NOT NULL UNIQUE,
  name text, geometry jsonb NOT NULL DEFAULT '[]', synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(route_id, direction)
);
-- Latest state per navigation device, rewritten on every poll.
CREATE TABLE IF NOT EXISTS vehicles_live (
  device text PRIMARY KEY, gos_num text, route_id text REFERENCES routes, direction smallint,
  route_number text, lon double precision NOT NULL, lat double precision NOT NULL, speed real, heading smallint,
  nav_time timestamptz NOT NULL, received_at timestamptz NOT NULL, big_jump boolean NOT NULL DEFAULT false,
  state_id integer, low_floor boolean, wifi boolean, anim jsonb
);
CREATE INDEX IF NOT EXISTS vehicles_live_route ON vehicles_live(route_id, nav_time);
ALTER TABLE vehicles_live ADD COLUMN IF NOT EXISTS air_conditioning boolean;
ALTER TABLE gps_points ADD COLUMN IF NOT EXISTS speed real, ADD COLUMN IF NOT EXISTS heading smallint,
  ADD COLUMN IF NOT EXISTS big_jump boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS gps_points_time ON gps_points(observed_at);
-- Which vehicle served a planned trip (set by match_gps).
ALTER TABLE stop_calls ADD COLUMN IF NOT EXISTS vehicle text;
CREATE INDEX IF NOT EXISTS stop_calls_vehicle ON stop_calls(vehicle, actual_at) WHERE vehicle IS NOT NULL;
CREATE INDEX IF NOT EXISTS stop_calls_stop ON stop_calls(route_id, direction, seq, service_date);
-- Raw timetable rows per station (getStationSchedules), kept to rebuild trips and audit the source.
CREATE TABLE IF NOT EXISTS station_schedules (
  service_date date NOT NULL, route_id text NOT NULL REFERENCES routes, stop_id text NOT NULL REFERENCES stops,
  planned_at timestamptz NOT NULL, element_id text, ord integer,
  PRIMARY KEY(service_date, route_id, stop_id, planned_at)
);
-- One row per collector task: data completeness and API outages on the dashboard.
CREATE TABLE IF NOT EXISTS collector_runs (
  id bigserial PRIMARY KEY, started_at timestamptz NOT NULL, task text NOT NULL, ok boolean NOT NULL,
  items integer NOT NULL DEFAULT 0, error text, duration_ms integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS collector_runs_time ON collector_runs(task, started_at);
-- Hourly activity survives the GPS retention window.
CREATE TABLE IF NOT EXISTS vehicle_activity_hourly (
  hour timestamptz NOT NULL, route_id text NOT NULL, vehicles integer NOT NULL, samples integer NOT NULL,
  avg_speed real, PRIMARY KEY(hour, route_id)
);
-- First raw answer of each API command, to check real formats against the documentation.
CREATE TABLE IF NOT EXISTS api_samples (
  command text PRIMARY KEY, captured_at timestamptz NOT NULL, request jsonb, response jsonb
);
