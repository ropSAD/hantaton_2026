import csv
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from import_data import read_package
from database.operational import extract_arrivals, inspect_signals


class OperationalTests(unittest.TestCase):
    def setUp(self):
        space=tempfile.TemporaryDirectory()
        self.addCleanup(space.cleanup)
        self.folder=Path(space.name)/"sample"
        shutil.copytree(Path(__file__).parents[1]/"sample", self.folder)

    def test_calendar_exception_excludes_trip(self):
        (self.folder/"exceptions.csv").write_text("version,service_date,runs\ndemo-weekend,2026-11-28,0\n")
        with self.assertRaisesRegex(ValueError,"outside calendar"):
            read_package(self.folder)

    def test_cancelled_and_duplicate_excluded(self):
        path=self.folder/"trip_status.csv"
        rows=path.read_text().splitlines()
        rows[1]=rows[1].replace("scheduled","cancelled")
        rows[2]=rows[2].replace("scheduled","duplicate")
        path.write_text("\n".join(rows)+"\n")
        package=read_package(self.folder)
        self.assertEqual(len(package[4]),190)
        self.assertEqual(len(package[3]),40)

    def test_radius_and_reentry(self):
        t=datetime.now(timezone.utc)
        # 0.0002 degrees latitude is about 22 metres.
        points=[(t,(70,60.0002)),(t+timedelta(seconds=1),(70,60.0001)),
                (t+timedelta(seconds=50),(70,60.002))]
        arrivals=extract_arrivals(points,[(70,60),(70,60.002)])
        self.assertEqual(arrivals,{0:t,1:points[-1][0]})

    def test_gps_first_detection_uses_assignment(self):
        path=self.folder/"arrivals.csv"
        with path.open(newline="") as stream:
            rows=list(csv.DictReader(stream))
        row=rows[0]
        stamp=row["actual_at"]
        row["actual_at"]=""
        with path.open("w",newline="") as stream:
            w=csv.DictWriter(stream,fieldnames=row);w.writeheader();w.writerows(rows)
        (self.folder/"gps.csv").write_text("service_date,direction,source,external_trip,lon,lat,observed_at\n"
              f"2026-11-28,0,sample-fleet,vehicle-run-001,73.4083,61.2381,{stamp}\n")
        package=read_package(self.folder)
        self.assertEqual(len(package[4]),200)
        self.assertEqual(len(package[6]["estimates"]),1)

    def test_gap_off_route_and_frozen(self):
        t=datetime.now(timezone.utc)
        points=[(t+timedelta(seconds=60*i),(70,60)) for i in range(7)]
        points.append((t+timedelta(seconds=650),(72,63)))
        usable, flags = inspect_signals(points,[(70,60),(70,60.002)])
        self.assertEqual({flag for _,flag,_ in flags},{"stuck","gap","off_route"})
        self.assertEqual(len(usable),5)

    def test_normalize_route_and_stop_ids_on_input(self):
        (self.folder/"identifier_source.csv").write_text("source\nexample\n")
        with (self.folder/"identifiers.csv").open("a",newline="") as stream:
            w=csv.writer(stream)
            w.writerow(["example","route","S12","new-route"])
            for i in range(6):
                w.writerow(["example","stop",f"demo-stop-{i}",f"canonical-{i}"])
        route,stops,sequence,trips,passages,vehicles,ops=read_package(self.folder)
        self.assertEqual(route["id"],"new-route")
        self.assertEqual(sequence[0,0],"canonical-0")
        self.assertTrue(all(p[0]=="new-route" for p in passages))
