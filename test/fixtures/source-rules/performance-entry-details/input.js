const perf = require('perf_hooks');
new perf.PerformanceObserver(list); // possible
perf.performance.getEntriesByType('gc'); // possible
