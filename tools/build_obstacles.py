"""Makes data/obstacles.json from the official Swiss obstacle data set (FOCA, opendata.swiss).

The original is a 400 MB KML file, far too much for a tablet. Run it by hand to update the file. Usage: python tools/build_obstacles.py [file.kmz]
"""

import json
import pathlib
import re
import sys
import tempfile
import urllib.request
import zipfile

URL = 'https://data.geo.admin.ch/ch.bazl.luftfahrthindernis/luftfahrthindernis/luftfahrthindernis_4326.kmz'
TARGET = pathlib.Path(__file__).parent.parent / 'data' / 'obstacles.json'
MIN_HEIGHT = 60  # m above ground. Lower ones matter near airfields only and would triple the size.
MIN_COUNT = 3000  # Fewer means that the format has changed


def read_placemarks(source):
    """Yields the text of one placemark after the other, without reading the whole file into memory."""
    with zipfile.ZipFile(source) as archive:
        name = next(n for n in archive.namelist() if n.endswith('.kml'))
        with archive.open(name) as file:
            rest = ''
            while chunk := file.read(8_000_000):
                parts = (rest + chunk.decode('utf-8', 'replace')).split('</kml:Placemark>')
                rest = parts.pop()
                yield from parts


def get(text, name):
    match = re.search(rf'<kml:SimpleData name="{name}">([^<]*)<', text)
    return match.group(1) if match else ''


def build(source):
    lines, points = [], []
    for text in read_placemarks(source):
        height = float(get(text, 'maxHeightAGL') or 0)
        if height < MIN_HEIGHT:
            continue
        raw = re.search(r'<kml:coordinates>([^<]+)<', text)
        if not raw:
            continue
        coordinates = [[round(float(v), 4) for v in c.split(',')[:2]] for c in raw.group(1).split()]
        kind = get(text, 'obstacleType')
        is_line = '<kml:LineString>' in text
        kind = ('line' if kind == 'TRANSMISSION_LINE' else 'cable' if is_line else 'wind' if 'WIND' in kind
                else 'crane' if 'CRANE' in kind else 'mast')
        top = float(get(text, 'topElevationAMSL') or 0)
        entry = [kind, round(height * 3.28084), round(top * 3.28084), coordinates if is_line else coordinates[:1]]
        (lines if is_line else points).append(entry)
    # The parts of a power line become one line. The highest values count for all of it.
    joined = []
    for kind, height, top, coordinates in lines:
        last = joined[-1] if joined else None
        if last and last[0] == kind and len(last[3]) < 12 and last[3][-1] == coordinates[0]:
            last[1], last[2] = max(last[1], height), max(last[2], top)
            last[3].extend(coordinates[1:])
        else:
            joined.append([kind, height, top, coordinates])
    unique = {json.dumps(e) for e in joined + points}
    return sorted((json.loads(e) for e in unique), key=lambda e: e[3][0])


def main():
    if len(sys.argv) > 1:
        source = sys.argv[1]
        date = re.search(r'\d{4}-\d{2}-\d{2}', ' '.join(zipfile.ZipFile(source).namelist())).group(0)
        obstacles = build(source)
    else:
        with tempfile.TemporaryFile() as file:
            with urllib.request.urlopen(URL, timeout=120) as response:
                while chunk := response.read(1_000_000):
                    file.write(chunk)
            date = re.search(r'\d{4}-\d{2}-\d{2}', ' '.join(zipfile.ZipFile(file).namelist())).group(0)
            obstacles = build(file)
    if len(obstacles) < MIN_COUNT:
        sys.exit(f'Only {len(obstacles)} obstacles found, the old file stays')
    TARGET.write_text(json.dumps({'date': date, 'minHeight': MIN_HEIGHT, 'obstacles': obstacles}, separators=(',', ':')), 'utf-8')
    print(f'{len(obstacles)} obstacles of {date}, {TARGET.stat().st_size / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
