const {
  createAthleteProfilePrivacyHandler,
  createAthleteProfilePrivacyVersionHandler,
  createAthletePrivacyReceiptWitness
} = require('./athlete-profile-privacy-core.cjs');

function registerAthleteProfilePrivacy(functions, dependencies) {
  const deps = { ...dependencies, HttpsError: functions.https.HttpsError };
  return {
    getAthleteProfilePrivacyVersion: functions.https.onCall(createAthleteProfilePrivacyVersionHandler(deps)),
    updateAthleteProfilePrivacy: functions.https.onCall(createAthleteProfilePrivacyHandler(deps)),
    witnessAthleteProfilePrivacyCommit: functions.runWith({ failurePolicy: true })
      .firestore.document('athleteProfiles/{profileId}')
      .onUpdate(createAthletePrivacyReceiptWitness(deps))
  };
}

module.exports = { registerAthleteProfilePrivacy };
