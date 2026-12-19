// The one shape of a remover: what every call that registers a hook, a listener or an input returns.

/** Takes back what a call registered (a hook, a listener, an input); a second call does nothing. */
export type Disposer = () => void;
