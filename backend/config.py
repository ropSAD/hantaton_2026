"""Runtime settings. Every threshold lives here and is overridable through the environment."""
import os
from zoneinfo import ZoneInfo

LOCAL = ZoneInfo("Asia/Yekaterinburg")


def _int(name, default):
    value = os.environ.get(name, "").strip()
    return int(value) if value else default


# SmartTransport access (see .env.smarttransport)
API_URL = os.environ.get("SMARTTRANSPORT_API_URL", "")
REGION = _int("SMARTTRANSPORT_REG", 0)
# Surgut returns UTC in navTime, including timestamps without a Z suffix.
NAV_TIMEZONE = ZoneInfo(os.environ.get("SMARTTRANSPORT_NAV_TZ", "").strip()
                       or ("UTC" if REGION == 86002 else LOCAL.key))
TOKEN = os.environ.get("SMARTTRANSPORT_TOKEN", "")
WUID = os.environ.get("SMARTTRANSPORT_WUID") or None
ROUTE_IDS = sorted({int(v) for v in os.environ.get("SMARTTRANSPORT_ROUTE_IDS", "").split(",") if v.strip()})
# Route types kept on the map, as in the portal client: 1 = bus, 3 = route taxi (trolleybuses etc. are skipped).
ROUTE_TYPES = {int(v) for v in os.environ.get("SMARTTRANSPORT_ROUTE_TYPES", "1,3").split(",") if v.strip()}

# Collector cadence, seconds
POLL_SECONDS = _int("COLLECTOR_POLL_SECONDS", 10)
CATALOG_SECONDS = _int("COLLECTOR_CATALOG_SECONDS", 6 * 3600)
MATCH_SECONDS = _int("COLLECTOR_MATCH_SECONDS", 120)
SCHEDULE_REQUESTS_PER_SECOND = _int("COLLECTOR_SCHEDULE_RPS", 2)
MAX_BACKOFF_SECONDS = _int("COLLECTOR_MAX_BACKOFF", 300)
RETENTION_DAYS = _int("GPS_RETENTION_DAYS", 14)

# GPS freshness
STALE_SECONDS = _int("GPS_STALE_SECONDS", 120)     # no delay estimate on the map
LOST_SECONDS = _int("GPS_LOST_SECONDS", 180)       # remove the last position from the map
STOP_RADIUS_METRES = _int("STOP_RADIUS_METRES", 35)  # 25-50 m by the task

# Deviation classes, seconds of actual (or forecast) minus planned time. Preliminary, not a carrier norm:
# blue < -1 min; green -1..+3 min inclusive; yellow >3 and <5; orange 5..<10; red >= 10; grey unknown.
EARLY_SECONDS = _int("DELAY_EARLY_SECONDS", 60)
ON_TIME_SECONDS = _int("DELAY_ON_TIME_SECONDS", 180)
SMALL_SECONDS = _int("DELAY_SMALL_SECONDS", 300)
SIGNIFICANT_SECONDS = _int("DELAY_SIGNIFICANT_SECONDS", 600)

# Time loss on a segment A->B = deviation at B - deviation at A (one matched trip). Classes:
# green < 1 min; yellow 1..<3; orange 3..<5; red 5..<10; dark red >= 10; grey: fewer than LOSS_MIN_OBSERVATIONS.
LOSS_THRESHOLDS = tuple(int(v) for v in os.environ.get("LOSS_THRESHOLDS", "60,180,300,600").split(","))
LOSS_MIN_OBSERVATIONS = _int("LOSS_MIN_OBSERVATIONS", 3)
LOSS_MAX_ABS_SECONDS = _int("LOSS_MAX_ABS_SECONDS", 3600)  # larger jumps are matching errors, excluded

DELAY_CLASSES = ("early", "on_time", "small", "significant", "critical", "unknown")


def classify(delay_seconds):
    """Deviation class; None means the trip could not be matched reliably."""
    if delay_seconds is None:
        return "unknown"
    if delay_seconds < -EARLY_SECONDS:
        return "early"
    if delay_seconds <= ON_TIME_SECONDS:
        return "on_time"
    if delay_seconds < SMALL_SECONDS:
        return "small"
    if delay_seconds < SIGNIFICANT_SECONDS:
        return "significant"
    return "critical"


def loss_level(loss_seconds, observations):
    if loss_seconds is None or observations < LOSS_MIN_OBSERVATIONS:
        return "none"
    a, b, c, d = LOSS_THRESHOLDS
    if loss_seconds < a:
        return "free"
    if loss_seconds < b:
        return "slow"
    if loss_seconds < c:
        return "busy"
    return "jam" if loss_seconds < d else "standstill"


def public_settings():
    return dict(early_seconds=EARLY_SECONDS, on_time_seconds=ON_TIME_SECONDS, small_seconds=SMALL_SECONDS,
                significant_seconds=SIGNIFICANT_SECONDS, stale_seconds=STALE_SECONDS, lost_seconds=LOST_SECONDS,
                poll_seconds=POLL_SECONDS, stop_radius_metres=STOP_RADIUS_METRES, timezone="Asia/Yekaterinburg",
                loss_thresholds=list(LOSS_THRESHOLDS), loss_min_observations=LOSS_MIN_OBSERVATIONS)
