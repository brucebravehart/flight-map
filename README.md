# Flight Map

This is both a website and Progressive Web-App (PWA) to plan and execute flights.

## Features:

- Plan several flights. Each one goes through Plan, Brief, Preflight, Fly and Debrief, and only moves on when everything is done (see [docs/WORKFLOW.md](docs/WORKFLOW.md))
- In flight, the app follows the phases (departure, en route, arrival, landing) by itself and shows the prepared frequencies, charts, notes and checklist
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
- [x] Guided setup
- [x] Units and a drawing for each aircraft
- [ ] DABS Data (only a link so far)
- [ ] Traffic (ADS-B Exchange, other sites)
- [ ] Tutorial Page

### Ideas

Not decided yet. **(S)** small, **(M)** medium, **(L)** large. **(?)** needs something checked first: a data source,
its license, or whether a web app on the iPad can do it at all. **(!)** known to be blocked for a pure web app: needs a
server, a contract or a native app, see [What is still missing](docs/WORKFLOW.md#what-is-still-missing).

**Most useful next**

- [ ] Spoken or audible warnings for airspace, terrain and lost GPS, so nobody has to look at the screen (S, ?)
- [ ] Turn-back point: "turn around here until 14:20", with a reminder in flight (S)
- [ ] Glide range ring around the aircraft, from glide ratio, height above ground and wind (M)
- [ ] Reporting points and VFR routes as waypoints, with the matching approach chart one tap away (M, ?)

**Plan**

- [ ] Save favourite routes and fly them again, or in reverse (S)
- [ ] Compare cruising altitudes by wind, time and fuel (S)
- [ ] Several legs in one flight, with fuel stops and a load for each leg (L)
- [ ] Import and export routes (GPX, Garmin FPL), and share one by link or QR code (M)
- [ ] Power settings: cruise speed and fuel flow by altitude instead of one fixed value (M)
- [ ] Climb and descent in the time and fuel calculation, with the top of descent on the map (M)
- [ ] Own notes for each airfield: landing fee, fuel, restaurant, circuit, noise rules (S)

**Brief**

- [ ] NOTAM on the map and in the list along the route (L, !)
- [ ] TAF, GAFOR and SIGMET inside the app, through a small server (M, !)
- [ ] Rain radar and satellite picture on the map, with its age (M, !)
- [ ] Webcams along the route and at the passes (M, ?)
- [ ] Personal minimums: own limits for wind, crosswind, ceiling and visibility, checked against the weather (S)
- [ ] Föhn warning from the pressure difference across the Alps (S)
- [ ] Best departure time: compare the forecast over the next hours (M)

**Preflight**

- [ ] Reminders for insurance, annual check, 50 h check and ARC of the aircraft (S)
- [ ] Documents of pilot and aircraft as photo or PDF, also without a connection (M)
- [ ] Saved passengers with their mass, and a briefing card to show them (S)
- [ ] Read a chart or a weighing report with the camera instead of typing (L, ?)

**Fly**

- [ ] Emergency page: nearest airfield, 121.500, 7700, own position to read out, checklist (S)
- [ ] Traffic circuit drawn at the destination, with height and direction (M)
- [ ] Radio help: prepared calls with callsign, position and altitude filled in (M)
- [ ] Obstacles and cables on the map, with a warning (M, ?)
- [ ] Night colors that keep the eyes adapted to the dark (S)
- [ ] Simple mode for turbulence: fewer and larger buttons (S)
- [ ] External GPS, FLARM or ADS-B receiver (SkyEcho, Stratux), also for traffic without internet (L, !)
- [ ] Attitude and heading from the receiver as an extra view, not a replacement for instruments (L, !)

**Log**

- [ ] Statistics: airfields visited, hours per aircraft and month, map of all flights (M)
- [ ] Revalidation of the class rating: 12 h, 12 take-offs and landings, training flight (S)
- [ ] Import an existing logbook (CSV) and print it as PDF (M)
- [ ] Rate the approach and landing from the track: speed, glide path, touchdown point (M)
- [ ] Cost of the flight: hour price, landing fees, split between the people on board (S)
- [ ] Photos on the track, placed by their time (M)

**App**

- [ ] Simulator mode that flies the planned route, for learning and testing (S)
- [ ] Sync between iPad and phone (L, !)
- [ ] Automatic reminder to save a backup (S)
- [ ] German, French and Italian (M)
- [ ] Charts and airspaces of the neighbouring countries, and Swiss restricted and danger areas (L, ?)
- [ ] Automatic tests before each deployment (M)

* **3D Synthetic Vision Technology (SVT):** Real-time 3D rendering of surrounding terrain, obstacles, bodies of water, runway markings, and "highway-in-the-sky" flight path boxes overlaid directly onto the primary flight display.
* **Runway & Surface Safety Alerting:** Audio and visual warning systems (such as Garmin SurfaceWatch, ROA, and ROAAS) that alert pilots if the aircraft is aligned with a taxiway, the wrong runway, a runway too short for takeoff/landing performance, or at risk of a runway overrun or traffic conflict.
* **3D Airport Moving Maps:** Interactive, high-detail airport surface diagrams (such as Garmin 3D SafeTaxi) that display taxiways, runways, hangars, and the aircraft's exact real-time position on the ground.
* **Integrated Weather & Traffic Overlays:** Real-time display of onboard Doppler weather radar, satellite weather feeds, terrain awareness warnings (TAWS), ADS-B traffic, and collision avoidance advisories (TCAS).
* **Global Performance-Based Navigation & Data Comm:** Support for precision satellite approaches (LPV/ILS) and text-based air traffic control messaging (such as CPDLC, FANS 1/A+, and ACARS) to reduce voice radio workload.
* **All-in-One Integrated Comms & Audio:** Avionics displays (such as the Garmin AXIS series) that build IFR GPS, navigation/communication radios, a multi-place intercom, dual-frequency monitoring, radio playback, and a dedicated emergency button directly into the screen bezel.
* **Sensor-Linked Electronic Checklists & System Synoptics:** Interactive digital checklists that automatically verify aircraft sensor states alongside real-time schematic diagrams for fuel, electrical, hydraulic, environmental, and engine systems.
* **Turbulence-Stabilized Touchscreens & Voice Control:** Multi-touch displays engineered with finger-resting bezels and radial menus for accuracy in rough air, paired with cockpit voice recognition (such as Garmin Telligence) to tune radios or change displays hands-free.
* **Wire & Obstacle Detection (Helicopters):** Specialized terrain and hazard alerting systems (such as Garmin WireAware) that map power lines and low-altitude obstacles for rotorcraft operations.

### Design Conception

Have a bar below to swipe (or tap) to switch between phases of the flight. Note area is either over under with the map on a seperate pane.
