// Worker script of this check that fails while loading, as a worker whose module cannot be loaded does.
throw new Error('this worker script fails to load');
