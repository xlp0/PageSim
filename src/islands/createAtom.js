export function createAtom(initialValue) {
  let value = initialValue;
  const listeners = new Set();
  return {
    get() {
      return value;
    },
    set(nextValue) {
      value = nextValue;
      for (const listener of listeners) listener(value);
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(value);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
