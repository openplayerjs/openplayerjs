/**
 * A stand-in for the OM SDK service script (omweb-v1.js), which IAB Tech Lab distributes only to
 * registered partners and which cannot be committed here.
 *
 * It speaks the same protocol as the real service, using the Session Client's own message classes:
 * the client finds `omid.v1_SessionServiceCommunication` on the window and sends it serialized
 * InternalMessages. The service records every call and answers `registerSessionObserver` with
 * sessionStart / sessionFinish events, so the client behaves as it does against the real service.
 *
 * What it does not do: load verification scripts, measure viewability, or validate anything the
 * real service validates. The Session Client itself still rejects bad arguments (wrong types,
 * out-of-range volume) and events sent before the session has started.
 */

const PREFIX = 'SessionService.';

export function installStandInService(modules) {
  const DirectCommunication = modules['omid.common.DirectCommunication'];
  const InternalMessage = modules['omid.common.InternalMessage'];
  const { deserializeMessageArgs, serializeMessageArgs } = modules['omid.common.ArgsSerDe'];

  const communication = new DirectCommunication();
  /** Every call the client made, as `{ method, args, adSessionId }`; the id is taken out of `args`. */
  const calls = [];
  const observers = [];
  const session = { creativeType: 'definedByJavaScript', impressionType: 'definedByJavaScript' };

  const notify = (type, data = {}) => {
    for (const { guid, version, from, adSessionId } of observers) {
      const event = { adSessionId, timestamp: Date.now(), type, data };
      communication.sendMessage(new InternalMessage(guid, 'response', version, serializeMessageArgs(version, [event])), from);
    }
  };

  communication.onMessage = (message, from) => {
    if (!message.method.startsWith(PREFIX)) return;
    const method = message.method.slice(PREFIX.length);
    const args = deserializeMessageArgs(message.version, message.args);
    calls.push({ method, args: args.slice(0, -1), adSessionId: args[args.length - 1] });

    if (method === 'registerSessionObserver') {
      observers.push({ guid: message.guid, version: message.version, from, adSessionId: args[0] });
    } else if (method === 'setCreativeType') {
      session.creativeType = args[0];
    } else if (method === 'setImpressionType') {
      session.impressionType = args[0];
    } else if (method === 'startSession') {
      notify('sessionStart', { creativeType: session.creativeType, impressionType: session.impressionType, ...args[0] });
    } else if (method === 'finishSession') {
      notify('sessionFinish');
    }
  };

  window.omid = { v1_SessionServiceCommunication: communication };
  window.omidService = { calls };
}
