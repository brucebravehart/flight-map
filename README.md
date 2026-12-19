# Flight Map

This is both a website and Progressive Web-App (PWA) to plan and execute flights.

## Features:

- Plan several flights. Each one goes through Plan, Brief, Preflight, Fly and Debrief, and only moves on when everything is done (see [docs/WORKFLOW.md](docs/WORKFLOW.md))
- In flight, the app follows the phases (departure, en route, arrival, landing) by itself and shows the prepared frequencies, charts, notes and checklist
- Official ICAO and glider chart of Switzerland, airspaces, airfields and navaids
- Route with wind, times, fuel, terrain profile and airspaces
- Cruising altitudes and departure times compared, climb and descent, turn-back point, power settings
- Routes: save, reverse, GPX and Garmin FPL, share by link or QR code
- METAR, TAF, forecast, foehn, personal minimums, daylight, runway wind and ICAO flight plan text
- NOTAM (pasted) and DABS (as PDF) on the map, in the list along the route and in the warnings
- Rain radar, satellite picture, webcams, gliders and light aircraft, each with its age
- Restricted areas, airspaces of the neighbouring countries and reporting points
- Mass and balance, take-off and landing distances, checklists, list of open points
- Documents, passengers with a briefing card, reminders for maintenance and insurance
- Next waypoint, direct-to, nearest airfields, warnings for airspace, terrain, obstacles and runways, also spoken
- Emergency page, prepared radio calls, traffic circuit, glide range, 3D view from behind the aircraft with the route as gates at the planned altitude, and airspaces and obstacles at their real height
- Night colors, and a simple mode with fewer and larger buttons
- Simulator that flies the planned route, and a tutorial
- Typed and handwritten notes, with finger, Apple Pencil or any other pen
- Flight recording with replay, photos, rating of the approach, cost
- Logbook with statistics, revalidation, print, CSV import and export, GPX export
- Backup of all data except PDF charts, documents and photos, with a reminder
- Buttons, titles and warnings in English, German, French and Italian. Longer explanations are in English.
- Guided setup: location, flight data, pilot, aircraft, home airfield with maps, charts
- Aviation, metric or imperial units, also different for each aircraft
- Reset that deletes all data on the device
- Open Source Vector Map
- GPS Tracking
- Adding Charts to the app in PDF Format. Swiss approach, area and airfield charts are placed on the map automatically, others with two landmarks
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

## Tests

Run `python tools/run_tests.py`, or open `tests/` on a local server. The page checks the calculations (navigation,
fuel, performance, NOTAM and DABS, airspaces, translations and more). The same page runs before every deployment, and
nothing is published if a test fails.

## Data

| Data | Source |
| --- | --- |
| ICAO and glider chart, terrain | swisstopo, FOCA |
| Obstacles in Switzerland from 60 m | FOCA, on opendata.swiss. `python tools/build_obstacles.py` makes a new `data/obstacles.json` |
| Airfields, runways, frequencies | OurAirports |
| Restricted areas, neighbouring countries, reporting points | [open flightmaps](https://www.openflightmaps.org/), made by volunteers, not certified. Please report errors there. |
| Forecast | Open-Meteo |
| TAF | MET Norway |
| Rain radar, satellite | RainViewer, DWD and EUMETSAT |
| Gliders and light aircraft | Open Glider Network |
| Webcams, base map | OpenStreetMap contributors, OpenFreeMap |

## Planned features

The ideas that were listed here are built, see [Features](#features) and [docs/WORKFLOW.md](docs/WORKFLOW.md). Some only
partly, and some can't work in a web app:

| Idea | What works, and why not more |
| --- | --- |
| NOTAM and DABS by themselves | Paste the NOTAM and open the DABS PDF in the app. The official pages don't let other websites read them. |
| GAFOR, SIGMET | Only a link. No free source can be read by a web app, it would need a contract or an own server. |
| All traffic (ADS-B) | Gliders and light aircraft from the Open Glider Network. The free ADS-B sites block other websites. It needs internet, is delayed and far from complete, so it never replaces looking outside. |
| External GPS, FLARM or ADS-B receiver, attitude and heading from it | These send over the local Wi-Fi, in a way that websites are not allowed to receive. Needs a native app. |
| Sync between iPad and phone | Needs a server with accounts. Instead, a backup can be sent from one device to the other. |
| Voice control | Speech recognition doesn't work in apps on the home screen of an iPad, and needs a connection. |
| Charts of the neighbouring countries | Their airspaces and reporting points are there. The official charts are not free, they can be added as PDF. |
| Several legs in one flight | Each leg is a flight of its own with its own load and fuel. "Plan the next leg" continues at the destination. |
| Obstacles and cables | Switzerland only, from 60 m above ground. Lower cables are missing. |
| 3D airport maps | Close up, the base map shows runways and taxiways, without a 3D model. A chart that is switched on covers them. |
| Precision approaches (LPV, ILS), CPDLC, ACARS | Need certified receivers and data links. |
| Radios, intercom, engine and system sensors | Need a connection to the avionics, which a tablet doesn't have. |
| Onboard weather radar, TCAS | Need equipment in the aircraft. |

### Design Conception

Have a bar below to swipe (or tap) to switch between phases of the flight. Note area is either over under with the map on a seperate pane.
