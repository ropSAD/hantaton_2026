BEGIN;

CREATE TABLE routes (
    id text PRIMARY KEY,
    name text NOT NULL,
    source text NOT NULL CHECK (source IN ('archive', 'demo', 'live'))
);
CREATE TABLE stops (
    id text PRIMARY KEY,
    name text NOT NULL,
    geom point NOT NULL
);
CREATE TABLE route_stops (
    route_id text NOT NULL REFERENCES routes,
    direction smallint NOT NULL CHECK (direction IN (0,1)),
    seq integer NOT NULL CHECK (seq >= 0),
    stop_id text NOT NULL REFERENCES stops,
    PRIMARY KEY (route_id, direction, seq)
);
CREATE TABLE passages (
    route_id text NOT NULL,
    direction smallint NOT NULL,
    service_date date NOT NULL,
    trip text NOT NULL,
    to_seq integer NOT NULL CHECK (to_seq > 0),
    planned_seconds integer NOT NULL CHECK (planned_seconds > 0),
    actual_seconds integer NOT NULL CHECK (actual_seconds >= 0),
    arrived_at timestamptz NOT NULL,
    PRIMARY KEY (route_id, direction, service_date, trip, to_seq),
    FOREIGN KEY (route_id, direction, to_seq) REFERENCES route_stops
);
CREATE INDEX passages_lookup ON passages (route_id, direction, service_date, arrived_at);
CREATE TABLE vehicles (
    id text PRIMARY KEY,
    route_id text NOT NULL REFERENCES routes,
    direction smallint NOT NULL CHECK (direction IN (0,1)),
    geom point NOT NULL,
    observed_at timestamptz NOT NULL
);
CREATE INDEX vehicles_lookup ON vehicles (route_id, direction);
-- Native coordinates also support installations without the spatial extension.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_available_extensions WHERE name='postgis') THEN
        CREATE EXTENSION IF NOT EXISTS postgis;
        ALTER TABLE stops ADD COLUMN location geometry(Point,4326) GENERATED ALWAYS AS
          (ST_SetSRID(ST_MakePoint(geom[0],geom[1]),4326)) STORED;
        CREATE INDEX stops_location ON stops USING gist(location);
    END IF;
END $$;
COMMIT;

