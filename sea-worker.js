// The searches by sea that would freeze the page: a leg's auto route, the range over its zones, the routing over
// past winds. The page sends the coast mask once, then jobs; each answer carries its job's id.
importScripts('sea-route.js', 'zone-range.js', 'weather-routing.js');

let mask = null;

const JOBS = {
  route: data => ({ path: seaRoute(mask, data.from, data.to) }),
  range: data => seaRange(mask, data.from, data.to),
  routing: data => legRouting(mask, data),
};

self.onmessage = ({ data }) => {
  if (data.type === 'mask') {
    mask = data.mask;
    return;
  }
  try {
    self.postMessage({ id: data.id, result: JOBS[data.type](data) });
  } catch (error) {
    self.postMessage({ id: data.id, error: error.message });
  }
};
