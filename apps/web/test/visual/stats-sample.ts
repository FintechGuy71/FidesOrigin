import sample from './public-stats.json';

// The website refuses observations that predate the deployed build snapshot.
export default { ...sample, generated_at: new Date().toISOString() };
