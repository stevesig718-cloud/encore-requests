/* Encore Plan settings shared by every Plan page.
   API: 'cloud' = encoremix.com (Supabase, every act signs in with its Encore account; see plan/CLOUD.md).
        An Apps Script /exec URL = the old Google back end (Booyah! only; plan/apps-script/, kept as a fallback).
        Empty = demo mode (data stays in this browser).
   BAND: the act used by the public quote page when its link has no ?act=. */
window.ENCORE_PLAN_CONFIG = {
  API: 'cloud',
  // Old Google back end, kept so nothing is lost: 'https://script.google.com/macros/s/AKfycbyo-rTKIfjbTdGj1azXdxGuivHTaENFkInX2ifsepVwbz0TijUdvPR3ZJ-qWS4yiZDgng/exec'
  BAND: 'booyah'
};
