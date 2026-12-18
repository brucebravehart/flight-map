# Flight Map

This is both a website and Progressive Web-App (PWA) to plan and execute flights.

## Features:

- The whole flight in five steps: Plan, Brief, Preflight, Fly, Log (see [docs/WORKFLOW.md](docs/WORKFLOW.md))
- Official ICAO and glider chart of Switzerland, airspaces, airfields and navaids
- Route with wind, times, fuel, terrain profile and airspaces
- METAR, forecast, daylight, runway wind and ICAO flight plan text
- Mass and balance, take-off and landing distances, checklists, list of open points
- Next waypoint, direct-to, nearest airfields, airspace and terrain warnings
- Flight recording with replay, logbook, GPX and CSV export
- Backup of all data except the PDF charts
- Open Source Vector Map
- GPS Tracking
- Adding Charts to the app in PDF Format
- Offline Capability
- Automatic Update System
- No Force-Updates

The app is not a certified navigation device. Official sources and the flight manual always take priority.

## How to use:

Open the website:
<https://brucebravehart.github.io/flight-map/>

If you want to use it as a PWA, on iOS go to "share" > "more" > "add to home screen"

## Planned features

- [x] Options Page: All Documents, Document Configs
- [x] Options Page: Configured Aircraft
- [x] Notepad system
- [x] PDF Overlay
- [x] Waypoint system
- [x] Phase System (Different Views and overlays depending on where you are in the flight)
- [x] Mass & Balance Calculator
- [x] Air Spaces (Switzerland, others as OpenAir file)
- [ ] DABS Data (only a link so far)
- [ ] Traffic (ADS-B Exchange, other sites)
- [ ] Tutorial Page

### Design Conception

Have a bar below to swipe (or tap) to switch between phases of the flight. Note area is either over under with the map on a seperate pane.
