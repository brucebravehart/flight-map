# Flight Map

This is both a website and Progressive Web-App (PWA) to plan and execute flights.

## Features:

- The whole flight in five steps: Plan, Brief, Preflight, Fly, Log (see [docs/WORKFLOW.md](docs/WORKFLOW.md))
- Official ICAO and glider chart of Switzerland, airspaces, airfields and navaids
- Route with wind, times, fuel, terrain profile and airspaces
- METAR, forecast, daylight, runway wind and ICAO flight plan text
- Mass and balance, take-off and landing distances, checklists, list of open points
- Next waypoint, direct-to, nearest airfields, airspace and terrain warnings
- Typed and handwritten notes, with finger, Apple Pencil or any other pen
- Flight recording with replay, logbook, GPX and CSV export
- Backup of all data except the PDF charts
- Guided setup: location, flight data, pilot, aircraft, home airfield with maps, charts
- Aviation, metric or imperial units, also different for each aircraft
- Reset that deletes all data on the device
- Open Source Vector Map
- GPS Tracking
- Adding Charts to the app in PDF Format
- Offline Capability
- Automatic Update System
- No Force-Updates

The app is not a certified navigation device. Official sources and the flight manual always take priority.

## Saving battery

Everything for the flight is loaded on the ground, in Preflight or before Start flight (see `flight/prepare.js`).
In flight the app only works when something changes. Keep it that way when adding functions:

- The map is only drawn again when it has to. The aircraft is a marker on top of it, and the map follows in steps.
- Below the ICAO chart the base map is switched off while the chart covers it completely.
- GPS: no permanent timers. On the ground it pauses after two minutes without moving, except during a flight.
- The screen only stays on during a flight or while the aircraft moves.
- Use `update()` of `ui.js` for values that are often the same, and `perFrame()` for dragging and writing.
- Store only what is new, for example the latest part of the track.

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
