// The searches by sea that would freeze the page: a leg's auto route, the range over its zones. The
// page sends the coast mask once, then jobs; each answer carries its job's id.
importScripts('sea-route.js', 'zone-range.js');

let mask = null;

self.onmessage = ({ data }) => {
  if (data.type === 'mask') {
    mask = data.mask;
    return;
  }
  try {
    const result = data.type === 'route' ? { path: seaRoute(mask, data.from, data.to) } : seaRange(mask, data.from, data.to);
    self.postMessage({ id: data.id, result });
  } catch (error) {
    self.postMessage({ id: data.id, error: error.message });
  }
};
