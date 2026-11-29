CREATE TABLE IF NOT EXISTS schedule_versions (
 route_id text NOT NULL REFERENCES routes, version text NOT NULL, valid_from date NOT NULL,
 valid_to date NOT NULL CHECK(valid_to>=valid_from), weekdays text NOT NULL CHECK(weekdays ~ '^[1-7]+$'),
 PRIMARY KEY(route_id,version)
);
CREATE TABLE IF NOT EXISTS calendar_exceptions (
 route_id text NOT NULL, version text NOT NULL, service_date date NOT NULL, runs boolean NOT NULL,
 PRIMARY KEY(route_id,version,service_date), FOREIGN KEY(route_id,version) REFERENCES schedule_versions
);
CREATE TABLE IF NOT EXISTS identifier_bridge (
 source text NOT NULL, kind text NOT NULL, external_id text NOT NULL, internal_id text NOT NULL,
 PRIMARY KEY(source,kind,external_id)
);
CREATE TABLE IF NOT EXISTS stop_calls (
 route_id text NOT NULL, direction smallint NOT NULL, service_date date NOT NULL, trip text NOT NULL, seq integer NOT NULL,
 planned_at timestamptz NOT NULL, actual_at timestamptz, forecast_at timestamptz, version text,
 status text NOT NULL CHECK(status IN ('scheduled','observed','early','cancelled','duplicate','missing')),
 source text NOT NULL, PRIMARY KEY(route_id,direction,service_date,trip,seq),
 FOREIGN KEY(route_id,direction,seq) REFERENCES route_stops, FOREIGN KEY(route_id,version) REFERENCES schedule_versions
);
CREATE INDEX IF NOT EXISTS stop_calls_period ON stop_calls(route_id,service_date,direction,planned_at);
CREATE TABLE IF NOT EXISTS gps_quality (
 route_id text NOT NULL REFERENCES routes, direction smallint NOT NULL, service_date date NOT NULL,
 trip text NOT NULL, observed_at timestamptz NOT NULL, flag text NOT NULL CHECK(flag IN ('gap','stuck','off_route')),
 details text NOT NULL, PRIMARY KEY(route_id,direction,service_date,trip,observed_at,flag)
);
-- Raw positions from the SmartTransport collector. Arrivals are derived by match_gps.py.
CREATE TABLE IF NOT EXISTS gps_points (
 vehicle text NOT NULL, route_id text NOT NULL REFERENCES routes, direction smallint NOT NULL CHECK (direction IN (0,1)),
 observed_at timestamptz NOT NULL, geom point NOT NULL, PRIMARY KEY(vehicle,observed_at)
);
CREATE INDEX IF NOT EXISTS gps_points_route ON gps_points(route_id,observed_at);
-- Official non-working days. Fixed federal holidays are preloaded; add government transfers yearly.
CREATE TABLE IF NOT EXISTS holidays (day date PRIMARY KEY, name text NOT NULL);
INSERT INTO holidays
SELECT make_date(y,m,d), n FROM generate_series(2025,2027) y,
 (VALUES (1,1,'Новый год'),(1,2,'Новогодние каникулы'),(1,3,'Новогодние каникулы'),(1,4,'Новогодние каникулы'),
         (1,5,'Новогодние каникулы'),(1,6,'Новогодние каникулы'),(1,7,'Рождество'),(1,8,'Новогодние каникулы'),
         (2,23,'День защитника Отечества'),(3,8,'Международный женский день'),(5,1,'Праздник Весны и Труда'),
         (5,9,'День Победы'),(6,12,'День России'),(11,4,'День народного единства')) h(m,d,n)
ON CONFLICT DO NOTHING;
-- Two vehicles serving one planned trip are recorded as a duplicate run.
ALTER TABLE gps_quality DROP CONSTRAINT IF EXISTS gps_quality_flag_check;
ALTER TABLE gps_quality ADD CONSTRAINT gps_quality_flag_check CHECK(flag IN ('gap','stuck','off_route','duplicate_run'));
