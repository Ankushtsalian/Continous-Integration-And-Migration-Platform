import helpers from 'pkg/helpers/'; // possible
import '@scope/pkg/lib/'; // possible
const internal = await import('#internal/'); // possible
export { helpers, internal };
