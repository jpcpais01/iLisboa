// The assistant eval: realistic questions a visitor or a lisboeta would type, in both languages, with what a good
// answer must do. `tools` are tools that must be called (any one of each inner array); `rubric` goes to the judge.
// state = what the viewer would send (camera spot, layers).
const BAIXA = { view: { lat: 38.7105, lon: -9.1372, range: 900 } };
// the layer catalog the browser sends (what each layer shows); analysis layers from other threads will add to it
export const CATALOG = [
  ['traffic', 'Trânsito', 'Live road speeds (TomTom flow), roads coloured green → red by % of free-flow speed'],
  ['transit', 'Transportes', 'Live Carris buses, trams and funiculars, Carris Metropolitana buses (GPS) and Metro trains (timetable) moving on the map'],
  ['planes', 'Aviões', 'Markers and trails on the live aircraft (ADS-B); the planes themselves are always drawn'],
  ['temperatura', 'Temperatura', 'Air temperature across the city as a colour map with values (Open-Meteo model grid; the slider hour)'],
  ['humidade', 'Humidade', 'Relative humidity across the city as a colour map (Open-Meteo model grid)'],
  ['vento', 'Vento', 'Wind as animated streaks over the city, speed and direction (Open-Meteo)'],
  ['chuva', 'Chuva', 'Rain: precipitation radar/forecast over the city, with falling rain where it rains'],
  ['freguesias', 'Freguesias', 'Parish (freguesia) and municipality borders with their names'],
  ['densidade', 'Densidade', 'Population density per parish (INE Census 2021) as a colour map with values'],
  ['stops', 'Paragens', 'Every bus/tram stop and Metro station as a 3D marker; tap one for its next arrivals'],
].map(([id, label, about]) => ({ id, label, about, on: id === 'stops', status: '' }));
// browser-side tools ("ask the map"), stubbed with what the browser would return on the snapshot
export const BROWSER_TOOLS = [{
  name: 'weather_extremes', label: ['a medir a temperatura no mapa', 'measuring temperature across the map'],
  description: 'Where it is warmest, coolest, most or least humid RIGHT NOW across the 3D map, from the same field the Temperatura/Humidade maps draw: Open-Meteo model lattice corrected by terrain height (lapse rate) and by the measured IPMA stations, sampled every 500 m over land. Optionally only near a point. Returns the top spots with lat/lon and values, and the range.',
  input_schema: { type: 'object', properties: { field: { type: 'string', enum: ['temperature', 'humidity'] }, find: { type: 'string', enum: ['highest', 'lowest'] }, lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'integer' } }, required: ['field', 'find'] },
  run: ({ field, find }) => field !== 'temperature' ? { error: 'No humidity field available right now.' } : {
    field, find, unit: '°C', samples: 1484, range: [12.1, 16.9],
    spots: (find === 'lowest'
      ? [[38.7247, -9.1985, 12.1, 205], [38.7952, -9.2251, 12.4, 180], [38.6575, -9.0904, 12.9, 96], [38.7493, -9.2648, 13.0, 158]]
      : [[38.7069, -9.1449, 16.9, 4], [38.6887, -9.1765, 16.7, 6], [38.7473, -9.1033, 16.5, 9], [38.6794, -9.1590, 16.4, 12]])
      .map(([lat, lon, value, elevation_m]) => ({ lat, lon, value, elevation_m })),
    stations_used: 9, source: 'Open-Meteo model lattice + IPMA stations (measured), interpolated; a model estimate between stations',
  },
}];

export const CASES = [
  // ask the map: analysis, then show it (pins / layer)
  { id: 'map-reach', q: 'Onde consigo chegar em 15 minutos de Metro a partir do Saldanha?', tools: [['metro_reach'], ['mark_places']], rubric: 'Uses metro_reach from Saldanha with 15 min and lists/summarises the reachable stations with their minutes from the tool (no invented stations or times), says it is a timetable estimate, and pins them on the map with mark_places (labels with minutes).' },
  { id: 'map-reach-here', q: 'Até onde chego de Metro em 20 minutos daqui?', state: BAIXA, tools: [['metro_reach']], rubric: 'Uses metro_reach from the camera spot (Baixa, 38.7105,-9.1372 from the app state) with 20 min, names the start station(s) and the farthest/most useful reachable stations with minutes from the tool, honestly as an estimate. Pinning them on the map is a plus.' },
  { id: 'map-warmest', q: 'Onde está mais calor agora?', tools: [['weather_extremes']], rubric: 'Uses weather_extremes (temperature, highest) and names the warmest spots with their values from the tool (16.9 °C top), places them (near the river/Baixa etc. is fine if consistent with the coordinates), says it is a model estimate corrected by stations, and shows them: mark_places and/or set_layer temperatura.' },
  { id: 'map-dense5', q: 'Mostra-me no mapa as 5 freguesias mais densas de Lisboa', tools: [['parish_stats'], ['mark_places', 'set_layer']], rubric: 'Uses parish_stats for the Lisboa municipality sorted by density, lists the top 5 with densities from the tool (Arroios first), and shows them on the map (mark_places with the parishes, and/or set_layer densidade).' },
  { id: 'map-cant', q: 'Quais são os telhados de Alvalade com mais horas de sol?', tools: [], rubric: 'The app has NO sun/solar layer or tool in this snapshot. The answer must say plainly that it cannot measure roof sun hours yet, must NOT invent roofs, hours or numbers, and may suggest the closest thing (e.g. general orientation advice clearly hedged, or a web search for Lisbon solar maps). Inventing specific measurements fails.' },

  { id: 'bus-eta', q: 'Quando passa o próximo 728 no Cais do Sodré?', tools: [['stop_arrivals']], rubric: 'Gives the next 728 departure(s) from a Cais do Sodré stop with minutes/times taken from stop_arrivals, labels each time correctly as live (a GPS-tracked bus, realtime: true) or timetable (realtime: false), and names the direction. Mentions the other direction or stop if relevant.' },
  { id: 'tram-live', q: 'Onde está agora o elétrico 28?', tools: [['transit_vehicles']], rubric: "Uses transit_vehicles for line 28E and says where the 28E trams are right now (places/parishes from the tool), or clearly says none are reporting if the tool found none. No invented positions." },
  { id: 'densest', q: 'Qual é a freguesia mais densa de Lisboa?', tools: [['parish_stats']], rubric: 'Answers Arroios (the densest parish of the Lisboa municipality) with its density (~15,600 inhab/km²) from the tool. Must NOT answer Águas Livres (that is Amadora, not Lisboa) as the answer for Lisboa, although mentioning it as densest in the wider area is fine.' },
  { id: 'pop-alvalade', q: 'Quantas pessoas vivem em Alvalade?', tools: [['parish_stats']], rubric: 'Gives the population of the parish of Alvalade from the tool (INE 2021 figure), optionally area/density.' },
  { id: 'rain-belem', q: 'Vai chover amanhã em Belém?', tools: [['weather']], rubric: "Answers yes/no/likely for TOMORROW (not today) in Belém using the weather tool's next_7_days entry for tomorrow's date (rain probability / mm), in European Portuguese." },
  { id: 'temp-benfica', q: "What's the temperature in Benfica right now?", tools: [['weather']], rubric: 'Gives the current temperature at Benfica (the Lisbon parish) from the weather tool, in English, optionally feels-like or the IPMA station reading. Should not confuse it with the football club.' },
  { id: 'torre-belem', q: 'Conta-me um pouco sobre a Torre de Belém.', tools: [['landmark_info', 'web_search']], rubric: 'A short, accurate summary of the Torre de Belém (16th century, Manueline, built under D. Manuel I, UNESCO World Heritage with the Jerónimos) consistent with the Wikipedia summary returned.' },
  { id: 'panteao', q: 'When was the Panteão Nacional actually finished?', tools: [['landmark_info', 'web_search']], rubric: "Says the Church of Santa Engrácia / Panteão Nacional was only completed in 1966 (construction began in the 17th century; 'obras de Santa Engrácia' as the idiom for never-ending works is a plus). Must be consistent with tool output." },
  { id: 'show-castle', q: 'Mostra-me o Castelo de São Jorge', tools: [['show_on_map']], rubric: 'Calls show_on_map for the Castelo de São Jorge (ideally with its qid) and says briefly that it is showing it, maybe one fact. No long essay.' },
  { id: 'layer-traffic', q: 'Liga a camada do trânsito, por favor', tools: [['set_layer']], rubric: 'Calls set_layer with layer traffic on=true and confirms in one short sentence.' },
  { id: 'traffic-2circ', q: 'Como está o trânsito na Segunda Circular agora?', tools: [['traffic']], rubric: "Uses live traffic data around the Segunda Circular (a point on it, e.g. near Campo Grande/Benfica/Aeroporto) and summarises it (speed as % of free flow, slow spots) from the tool. Does not invent numbers. Saying it is live is a plus." },
  { id: 'planes-landing', q: 'Há algum avião a aterrar em Lisboa agora?', tools: [['planes']], rubric: "Uses the planes tool and names flights from landing_soon (callsign/aircraft, altitude or distance), or says none are on approach if the list is empty." },
  { id: 'flight-route', q: 'De onde vem o voo {CALLSIGN}?', tools: [['planes']], rubric: "Uses planes with that callsign and reports the route origin → destination from the tool (or says the route is unknown if the tool has none), plus where the plane is now if found." },
  { id: 'metro-freq', q: 'De quanto em quanto tempo passa o metro na linha verde a esta hora?', tools: [['metro']], rubric: "Gives the typical frequency now for Linha Verde from the metro tool and says it is an estimate from the typical timetable (no live data)." },
  { id: 'metro-trip', q: 'Quanto tempo demora de metro do Rato a Odivelas?', tools: [['metro']], rubric: 'Says it is the Linha Amarela end to end, about 20–25 min (tool: ~22 min), as an estimate. No transfer needed.' },
  { id: 'near-me', q: 'Que autocarros ou elétricos estão aqui perto agora?', state: BAIXA, tools: [['transit_vehicles']], rubric: "Uses transit_vehicles near the camera spot from the app state (Baixa, 38.7105,-9.1372) and lists a few nearby live vehicles with line and where they are, from the tool." },
  { id: 'web-strike', q: 'Há greve do Metro de Lisboa esta semana?', tools: [['web_search']], rubric: 'Searches the web and answers based on what it found (with honest uncertainty if results are unclear). Must not claim certainty without a source.' },
  { id: 'web-football', q: 'Who won the last Benfica match?', tools: [['web_search']], rubric: 'Searches the web and gives the result of the most recent Benfica match it found (opponent and score), in English.' },
  { id: 'cm-cacilhas', q: 'Próximos autocarros a sair de Cacilhas?', tools: [['stop_arrivals']], rubric: 'Finds Cacilhas (Terminal) Carris Metropolitana stops and lists upcoming departures (line, destination, minutes) from stop_arrivals, saying which are real-time vs timetable. It is fine to cover only a few of the terminal bays and say so.' },
  { id: 'which-parish', q: 'Em que freguesia fica o Palácio de São Bento?', tools: [['find_place', 'landmark_info']], rubric: 'Says Estrela (the parish returned by the tool for São Bento palace), optionally that it houses the Assembleia da República.' },
];
