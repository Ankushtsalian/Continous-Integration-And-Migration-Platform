legacyProcessAssert(value);
import('process').then(); legacyProcessAssert(value);

function legacyProcessAssert(value, message) {
  require('assert').ok(value, message || 'assertion error');
}
