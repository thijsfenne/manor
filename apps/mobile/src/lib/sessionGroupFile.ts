import { File, Paths } from 'expo-file-system'
import { keepGroupFolds } from '@manor/client-runtime/session-overview-ui'

const file = new File(Paths.document, 'session-group-folds.json')

/** What this phone kept of the groups the user folded. A few bytes, so the first list draws them right away. */
const stored = () => {
  try {
    return file.exists ? file.textSync() : null
  } catch {
    return null
  }
}

keepGroupFolds(stored(), (folds) => file.write(folds))
