/**
 * imapflow for the two places that load it lazily. It is CommonJS, and a chunk of the
 * split server bundle gives a lazily imported CommonJS package only a default export;
 * this static re-export keeps the name in the bundle as well as from source.
 */
export { ImapFlow } from 'imapflow'
