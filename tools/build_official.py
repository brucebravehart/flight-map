"""Makes data/official.json: Swiss airfields and the areas of the flight information service, from official sources only.

- Places and names: data sets of the Federal Office of Civil Aviation (FOCA) on geo.admin.ch
- Frequency and elevation: read by eye from the ICAO chart 1:500 000, see CHART below
- Who gives flight information where: the violet line of the ICAO chart. Between Geneva and Zurich it is the border of
  the two control areas (CTA), which the FOCA publishes with coordinates. Around Basel it follows corners of the TMA.

With a new issue of the ICAO chart, compare CHART, STATIONS and BALE with it and change EDITION. Then run it by hand.
Needs curl. Usage: python tools/build_official.py
"""

import json
import math
import pathlib
import subprocess
import sys
import urllib.parse

TARGET = pathlib.Path(__file__).parent.parent / 'data' / 'official.json'
URL = 'https://api3.geo.admin.ch/rest/services/api/MapServer/identify?'
BOX = '5.8,45.7,10.6,47.9'
EDITION = 2026
SIMPLE = 0.0004  # Degrees, about 40 m, for the border between the areas
COARSE = 0.003  # For the rest, which is the border of the country

STATIONS = {'Zurich': 124.7, 'Geneva': 126.35, 'Bale': 130.9}
# From the French border to the south-east, around the TMA of Basel and back to the German border
BALE = [[7.0, 47.3486], [7.198, 47.3355], [7.485258, 47.250861], [7.548207, 47.232115], [7.611111, 47.213333], [7.673732, 47.229045],
        [7.736389, 47.244722], [7.811667, 47.291111], [7.858611, 47.32], [7.818376, 47.375563], [7.778056, 47.431111],
        [7.769432, 47.490115], [7.760789, 47.549118], [7.755278, 47.586667]]
BALE_OUTSIDE = [[7.755278, 47.8], [6.8, 47.8], [6.8, 47.3486]]  # Only the part in Switzerland counts

# Frequency in MHz (None if the chart has none next to the name) and elevation in ft. Others have the elevation of the FOCA.
CHART = {
    'LSGB': (122.155, 1312), 'LSGC': (118.130, 3368), 'LSGE': (120.630, 2293), 'LSGG': (None, 1411),
    'LSGK': (119.430, 3307), 'LSGL': (123.205, 2041), 'LSGN': (123.605, 1427), 'LSGP': (123.655, 1352),
    'LSGR': (127.705, 2372), 'LSGS': (118.275, 1582), 'LSGT': (124.680, 2257), 'LSGY': (131.130, 1421),
    'LSMA': (None, 1456), 'LSMD': (None, 1470), 'LSME': (None, 1401), 'LSMM': (130.155, 1893),
    'LSMP': (128.680, 1466), 'LSPA': (120.130, 1368), 'LSPD': (118.180, 1762), 'LSPF': (121.055, 1520),
    'LSPG': (128.475, 1526), 'LSPH': (134.980, 1506), 'LSPL': (119.405, 1575), 'LSPM': (118.530, 3241),
    'LSPN': (124.530, 1594), 'LSPO': (118.780, 1366), 'LSPR': (121.205, 850), 'LSPU': (122.080, 4354),
    'LSPV': (123.205, 1335), 'LSTA': (129.880, 2093), 'LSTB': (122.380, 1421), 'LSTO': (126.655, 2402),
    'LSTR': (133.205, 2178), 'LSTS': (120.055, 3304), 'LSTZ': (121.230, 3061), 'LSZA': (None, 915),
    'LSZB': (121.030, 1675), 'LSZC': (None, 1475), 'LSZE': (123.505, 1617), 'LSZF': (123.555, 1296),
    'LSZG': (120.105, 1411), 'LSZH': (None, 1417), 'LSZI': (119.555, 1788), 'LSZJ': (124.605, 2247),
    'LSZK': (120.355, 1759), 'LSZL': (134.825, 650), 'LSZM': (134.830, 1467), 'LSZN': (130.755, 1928),
    'LSZO': (122.455, 2146), 'LSZP': (123.155, 1437), 'LSZQ': (122.055, 1866), 'LSZR': (None, 1306),
    'LSZS': (135.330, 5602), 'LSZT': (119.305, 1539), 'LSZU': (122.155, 2372), 'LSZV': (118.355, 1660),
    'LSZW': (123.255, 1837), 'LSZX': (120.605, 1365), 'LSEC': (None, 1283), 'LSEG': (None, 2054),
    'LSER': (None, 2096), 'LSEY': (None, 4049), 'LSEZ': (130.005, 5312), 'LSXA': (None, 2461),
    'LSXB': (119.805, 1585), 'LSXC': (None, 2625), 'LSXE': (None, 1506), 'LSXG': (None, 2251),
    'LSXH': (None, 1526), 'LSXI': (120.530, 1900), 'LSXL': (None, 2625), 'LSXN': (None, 1772),
    'LSXO': (None, 2149), 'LSXP': (None, 1775), 'LSXS': (118.755, 2597), 'LSXT': (None, 2661),
    'LSXU': (None, 1768), 'LSXV': (None, 856), 'LSXW': (None, 1214),
}


def load(layer):
    """All features of a layer, the server returns 50 at a time."""
    found = []
    while True:
        query = urllib.parse.urlencode({
            'geometryType': 'esriGeometryEnvelope', 'geometry': BOX, 'mapExtent': BOX, 'sr': 4326, 'layers': f'all:ch.bazl.{layer}',
            'tolerance': 0, 'imageDisplay': '100,100,96', 'geometryFormat': 'geojson', 'limit': 50, 'offset': len(found)
        })
        answer = subprocess.run(['curl', '-sS', '--fail', '--retry', '2', '-m', '60', URL + query], capture_output=True, check=True).stdout
        part = json.loads(answer)['results']
        found += part
        if len(part) < 50:
            return found


def simplify(points, limit=SIMPLE):
    """Douglas-Peucker. Corners stay exactly where they are."""
    if len(points) < 3:
        return points
    (ax, ay), (bx, by) = points[0], points[-1]
    flat = math.cos(math.radians(ay))
    dx, dy = (bx - ax) * flat, by - ay
    length = math.hypot(dx, dy)

    def off(p):
        px, py = (p[0] - ax) * flat, p[1] - ay
        return abs(px * dy - py * dx) / length if length else math.hypot(px, py)
    far = max(range(1, len(points) - 1), key=lambda i: off(points[i]))
    if off(points[far]) <= limit:
        return [points[0], points[-1]]
    return simplify(points[:far + 1], limit)[:-1] + simplify(points[far:], limit)


def get_distance(p, ring):
    """Distance to the closest side in metres."""
    flat, best = math.cos(math.radians(p[1])), math.inf
    for a, b in zip(ring, ring[1:]):
        dx, dy = (b[0] - a[0]) * flat, b[1] - a[1]
        px, py = (p[0] - a[0]) * flat, p[1] - a[1]
        square = dx * dx + dy * dy
        t = max(0, min(1, (px * dx + py * dy) / square)) if square else 0
        best = min(best, math.hypot(px - t * dx, py - t * dy))
    return best * 111320


def split(ring, other):
    """Returns the simplified area and the part of its border that it has in common with the other one."""
    points = ring[:-1]
    is_common = [get_distance(p, other) < 100 for p in points]
    starts = [i for i, common in enumerate(is_common) if common and not is_common[i - 1]]
    if len(starts) != 1:
        sys.exit(f'The two areas touch in {len(starts)} parts')
    points = points[starts[0]:] + points[:starts[0]]
    count = sum(is_common)
    border = simplify(points[:count])
    return border + simplify(points[count - 1:] + points[:1], COARSE)[1:], border


def main():
    airfields = []
    for feature in load('flugplaetze-heliports') + load('gebirgslandeplaetze'):
        p = feature['properties']
        if not str(p.get('icao') or '').startswith('LS'):
            continue  # Basel is on French ground
        if p['icao'] == 'LSPW':
            continue  # For seaplanes
        metres = p.get('elevation')
        mhz, elevation = CHART.get(p['icao'], (None, round(metres / 0.3048) if metres else None))
        place = feature['geometry']['coordinates']
        place = place[0] if isinstance(place[0], list) else place
        airfields.append({
            'ident': p['icao'], 'name': p['name'], 'lng': round(place[0], 6), 'lat': round(place[1], 6),
            **({'mhz': mhz} if mhz else {}), **({'elevation': elevation} if elevation else {}),
            **({'isMountain': True} if 'gebirgslandeplaetze' in feature['layerBodId'] else {})
        })
    missing = set(CHART) - {a['ident'] for a in airfields}
    if missing or len(airfields) < 100:
        sys.exit(f'{len(airfields)} airfields, missing: {sorted(missing)}. The old file stays.')

    areas = {f['properties']['label'].split()[-1].title(): f['geometry']['coordinates'] for f in load('luftraeume-kontrollbezirke')}
    if set(areas) != {'Geneva', 'Zurich'} or any(len(a) != 1 or len(a[0]) != 1 for a in areas.values()):
        sys.exit(f'Unexpected control areas: {list(areas)}')
    geneva, border = split(areas['Geneva'][0][0], areas['Zurich'][0][0])
    zurich, _ = split(areas['Zurich'][0][0], areas['Geneva'][0][0])
    information = [  # The first one that fits counts
        {'name': 'Bale', 'mhz': STATIONS['Bale'], 'area': BALE + BALE_OUTSIDE + BALE[:1]},
        {'name': 'Geneva', 'mhz': STATIONS['Geneva'], 'area': geneva},
        {'name': 'Zurich', 'mhz': STATIONS['Zurich'], 'area': zurich}
    ]
    TARGET.write_text(json.dumps({
        'edition': EDITION, 'airfields': sorted(airfields, key=lambda a: a['ident']), 'information': information, 'borders': [border, BALE[1:]]
    }, ensure_ascii=False, separators=(',', ':')), 'utf-8')
    print(f'{len(airfields)} airfields, areas with {len(geneva)} and {len(zurich)} points, border with {len(border)}, {TARGET.stat().st_size / 1e3:.0f} kB')


if __name__ == '__main__':
    main()
