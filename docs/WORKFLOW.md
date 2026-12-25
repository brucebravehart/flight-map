# The VFR pilot workflow

Everything a private pilot does around a flight, from the first idea to the closed logbook, and where
FlightTrack helps. Written for VFR flights with light aircraft in Switzerland and its neighbours (EASA rules).

**Support**

- **App**: works inside FlightTrack
- **Link**: the app opens the official source and remembers that you checked it
- **Open**: not supported yet, see [What is still missing](#what-is-still-missing)

> FlightTrack is not a certified navigation device. The official sources, the aircraft flight manual (AFM/POH) and
> the rules of the air always take priority. The pilot in command decides.

## Overview

| Phase | Question it answers | When | Ends with |
| --- | --- | --- | --- |
| 0. Setup | Is my app ready? | Once, then when something changes | Aircraft, pilot and data are stored |
| 1. Plan | How do I get there? | Days before | A route with times and fuel |
| 2. Brief | Can I go today? | Hours before | Weather, NOTAM and airfields checked |
| 3. Preflight | Are the aircraft, the load and I ready? | At the aircraft | Go or no-go |
| 4. Fly | Where am I and what comes next? | In the air | Parked, engine off |
| 5. Log | What happened? | Right after | Logbook entry, lessons and defects recorded |

## 0. Setup

The installed app starts with a guided setup through these steps. Each one can be skipped and done later in the settings.

| Step | Support |
| --- | --- |
| Store the aircraft: registration, type, cruise speed, fuel flow, usable fuel | App |
| Store its weighing report: empty mass, arm, stations, limits, envelope | App |
| Store its take-off and landing distances from the AFM | App |
| Store its checklists | App |
| Store the pilot: name, class rating and medical expiry | App |
| Load the airfield database (airfields, runways, frequencies, navaids) | App |
| Load airspaces (Swiss control zones and areas, or an OpenAir file) | App |
| Load restricted areas, neighbouring countries and reporting points | App |
| Set personal minimums, language, spoken warnings and colors | App |
| Store power settings, climb, glide ratio, maintenance dates and price of the aircraft | App |
| Choose the home airfield and store the maps around it | App |
| Add approach charts, several at once. The app aligns them, the pilot checks the result | App |
| Back up and restore everything | App |
| Update everything that is old, with a reminder before | App |

## 1. Plan

| Step | Support |
| --- | --- |
| Choose date, off-block time and aircraft | App |
| Choose departure, destination and alternate | App |
| Draw the route on the chart (official Swiss ICAO chart, glider chart or base map) | App |
| Choose the cruising altitude, compared by wind, time and fuel | App |
| Reuse, reverse, import or share a route | App |
| Compare several routes by distance, time, fuel, wind and ground | App |
| Set own reminders, for example to change the frequency before a waypoint | App |
| Give waypoints an own name, remark, frequency and altitude limits | App |
| Save own places, search for towns and mountains | App, towns and mountains only in Switzerland and with a connection |
| Check terrain clearance along the route, in a side view with the airspaces | App |
| Check which airspaces the route crosses | App |
| Get the wind and calculate heading, ground speed and time for every leg | App |
| Calculate fuel: taxi, trip, contingency, alternate, final reserve | App |
| Print the operational flight plan, or save it as a spreadsheet | App |
| Continue in ForeFlight or Garmin Pilot | App, Garmin Pilot gets the route as a file |
| Check opening hours, PPR, customs, fuel and fees at the airfields | Link, own notes are kept for each airfield |
| Try the flight in the simulator | App |

## 2. Brief

| Step | Support |
| --- | --- |
| METAR of departure, destination and alternate | App |
| Forecast along the route at the planned time: cloud, visibility, freezing level, gusts, rain | App |
| TAF, foehn, own minimums, best departure time | App |
| GAFOR, SIGMET, low-level charts | Link |
| NOTAM and DABS | Link. Pasted NOTAM and the DABS PDF are shown on the map and along the route |
| Rain radar, satellite picture, webcams, measured wind, METAR as colored dots | App |
| Forecast map, and the next six days at an airfield | App |
| Daylight: sunset and end of civil twilight at the destination | App |
| Wind components on every runway | App |
| Aerodrome information and frequencies | App |
| Fill in the ICAO flight plan | App |
| File the flight plan | Link |
| Set a turn-back point and time before departure | App |

## 3. Preflight

| Step | Support |
| --- | --- |
| Am I fit and current? (IMSAFE, rating, medical, 3 landings in 90 days, own rules) | App |
| Documents on board, aircraft airworthy, maintenance due, open defects | App |
| Dip the tanks and compare with the fuel plan | App |
| Mass and balance for take-off and landing | App |
| Density altitude, take-off and landing distance with wind, compared with TORA and LDA | App |
| Outside check and other checklists | App |
| Passenger briefing, with a card to show | App |
| Go or no-go summary | App |
| Load maps, terrain, charts and weather for the flight | App, by itself |
| Read all charts of the flight in order, and draw on them | App |

## 4. Fly

| Step | Support |
| --- | --- |
| Record block-off, take-off, landing and block-on | App |
| See position, ground speed, track, altitude and height above ground | App |
| Follow the route: next waypoint, bearing, distance, time | App |
| Compare the arrival time with the plan | App |
| Checklists for each stage | App |
| Frequencies of the airfields along the route | App |
| Airspace 5 minutes ahead, terrain, obstacle ahead, wrong or short runway, also spoken | App |
| Emergency: position to read out, frequencies, nearest airfields, checklist | App |
| Radio calls, circuit of the approach chart, glide range, turn-back reminder | App |
| Remind to check fuel and switch tanks | App |
| Write down clearances, typed or by hand with a pen or finger | App |
| Approach chart on the map, or beside it in the split view | App |
| See the own height above the ground ahead, in the side view | App |
| Own reminders at a time or a place | App |
| Clock and stopwatch | App |
| Divert: nearest airfields and direct-to | App |
| See other traffic | App, only gliders and light aircraft, and only with internet |
| Close the flight plan | App reminds you |

## 5. Log

| Step | Support |
| --- | --- |
| Final times, fuel used, landings | App |
| Replay the track on the map with altitude and speed | App |
| Compare planned and actual time and fuel | App |
| Note what went well and what to do better | App |
| Record defects, so they show up before the next flight | App |
| Logbook entry with the columns of FCL.050 | App |
| Totals, recency, revalidation and statistics | App |
| Rate the approach, add photos, split the cost | App |
| Import an older logbook, print it | App |
| Signature of the instructor, endorsements | App, ask the authority whether it counts |
| Export the track (GPX) and the logbook (CSV) | App |

## How the app follows this workflow

### Flights and their stages

The **Plan** button on the map opens all flights: the one in the air, those waiting for their debriefing and the planned
ones. A new flight starts there, or with a tap on an airfield.

Every flight has a stage:

```text
Plan  ->  Brief  ->  Preflight  ->  Fly  ->  Debrief  ->  Logbook
```

- **One after the other.** The next stage opens once nothing is open in this one and the ones before. If something
  changes later (a new route, old weather), its point is open again.
- **Two kinds of open points.** Tasks have to be done: route, aircraft, flight phases, official sources, enough fuel,
  mass and balance within the limits, fit to fly. Everything else (for example low cloud or a missing alternate) has to
  be accepted by the pilot, one by one. The app never says "Go".
- **Only one flight in the air.** Others can be planned or debriefed at the same time, also while flying.
- **End flight** is the only way out of Fly. It opens the debriefing and brings back the normal map.

Nothing is typed twice: the route gives the weather locations, the fuel plan gives the mass, and the recorded track
gives the logbook times.

### Phases in flight

While flying, the app finds out the phase from position, height, take-off and landing:

| Phase | Begins |
|---|---|
| Before take-off | With Start flight |
| Departure | At take-off |
| En route | 5 NM from the departure |
| Arrival | 12 NM before the destination |
| Landing | 4 NM before the destination and below 2500 ft above it |
| After landing | At touchdown |

On short routes the distances shrink. A round trip only arrives on its last leg. After a Direct-to to another airfield,
arrival and landing belong to that airfield.

Each phase has its frequencies, charts, notes and checklist. En route, the frequencies begin with Zurich, Geneva or Basel Information, in the order of the route. Plan suggests them from the airfield data, from PDF charts
that carry the ICAO code in their name or cover the airfield, and from the checklists of the aircraft. The pilot changes
what doesn't fit and confirms the phases. The distances can be changed there too.

When a phase begins, its frequencies and notes appear below the next waypoint and its charts are switched on, all others
off. The ICAO chart is only shown in the phases where the pilot has chosen it, or after switching it on by hand. The pilot can choose another phase by hand, it stays until the next one begins.

### Rules for every screen

1. **The map has its space when it is needed.** Route, Fly and Debrief share the screen with it. Everything else uses
   almost the full screen with the map dimmed behind it, and a tap on the map leads back to exploring. While a flight is
   in the air, the map and its warnings always stay visible.
2. **The normal map is simple:** airfields and airspaces. Charts are added by the phase, or by hand under Layers, also right
   after they were added to the app. A chart whose position nobody has checked is never used in flight.
   Speed, track, height and GPS messages only appear in flight.
3. **Flying needs the least.** The panel starts closed. The next waypoint, the phase and warnings sit on the map.
4. **Say what is missing,** and lead to the place where it is solved.
5. **Never pretend.** Old or missing data is shown as such. An estimate is called an estimate.
6. **Automatic, but correctable.** Phase, take-off and landing are detected, and can be corrected.
7. **Works without a connection.** Only new weather and new data need one.
8. **Made for a battery, a finger and a pen.** Nothing runs without a reason, targets are large, and a pen can write,
   erase and read charts.
9. **Every tap shows an answer at once,** the work comes after it. A tap counts for what the finger touched, also if the
   page moves in that moment.
10. **Nothing gets lost.** Changes can be taken back, unsaved entries stay, interrupted downloads continue, and the back
    gesture never leaves the map in flight.
11. **A warning about terrain is never silent for long.** After OK it comes back after 45 seconds, or at once if it gets worse.

### What a typical flight looks like

1. **At home:** tap Plan, New flight. Put the route together on the map, then choose the aircraft
   and the alternate and check the phases.
2. **Before leaving:** read the weather in Brief, open the NOTAM and DABS, add them to the map if you like, and tick
   them off.
3. **At the aircraft:** in Preflight, enter fuel and load and do the checklists. Maps and terrain load by themselves,
   so open it once with a good connection.
4. **In the air:** tap Start flight. The app records, follows the phases and warns.
5. **After parking:** tap End flight, check the times, enter the fuel and save to the logbook.

## What is still missing

| Function | Why it is not in the app |
| --- | --- |
| Loading NOTAM and DABS automatically | The official pages don't let other websites read them. Paste the NOTAM, open the DABS PDF. |
| GAFOR and SIGMET inside the app | The free sources block web apps. A small server could pass them on. |
| Filing flight plans | Needs an account and an agreement with skyguide or another provider. |
| Complete traffic (ADS-B, FLARM) | Receivers send over local network protocols that a web app cannot receive. The internet source only has gliders and light aircraft, with a delay. |
| Class C above FL 100/130 | Not part of the warnings. It is printed on the ICAO chart. |
| Obstacles below 60 m or outside Switzerland | The low ones would make the file too large for a tablet, others have no common free source. |
| Counting touch-and-goes | The detection needs a stop below 30 kt. The number of landings can be corrected in Debrief. |
| AIP approach charts without importing PDFs | Needs a licence from the publishers. |
| Synchronisation between devices | Needs a server with accounts. Sending a backup is the replacement. |
| Recording while the app is in the background | Web apps are paused by iOS. The screen has to stay on. |
| Voice control | Doesn't work in installed web apps on the iPad. |
