'use strict';

(function (root, factory) {
  const policy = factory();
  if (typeof module === 'object' && module.exports) module.exports = policy;
  if (root) root.AttendigoWorkspacePolicy = policy;
})(typeof window === 'undefined' ? null : window, function () {
  const viewsByRole = {
    SUPER_ADMIN: ['platform', 'platformSchools', 'platformOnboard', 'platformDocuments', 'platformPlans', 'platformSecurity', 'platformReliability'],
    SCHOOL_ADMIN: ['dashboard', 'academic', 'students', 'studentAccounts', 'parents', 'teachers', 'schedules', 'myGateAttendance', 'form48Reports', 'classQrMonitor', 'offlineScanReviews', 'cloudSync', 'schoolBranding'],
    PRINCIPAL: [],
    DEPARTMENT_HEAD: ['dashboard', 'planner', 'students', 'teachers', 'schedules', 'sf2', 'ecr', 'officialBusiness', 'myGateAttendance', 'lunchQrAdmin'],
    TEACHER: ['dashboard', 'planner', 'classroomToolkit', 'ecr', 'myGateAttendance', 'teacherLunchQr', 'officialBusiness', 'students', 'studentAccounts', 'classAttendance', 'schedules', 'sf2', 'sf9'],
    GATE_KEEPER: ['students'],
    STUDENT: [],
    PARENT: []
  };

  const destinations = Object.freeze({
    PRINCIPAL: '/principal.html',
    STUDENT: '/student-portal.html',
    PARENT: '/parent-portal.html'
  });
  const teachingAssignmentViews = new Set(['students', 'studentAccounts', 'classAttendance', 'schedules', 'sf2']);
  const onlineAdminViews = new Set(['academic', 'studentAccounts', 'parents', 'form48Reports', 'classQrMonitor', 'offlineScanReviews', 'cloudSync', 'schoolBranding', 'schedules']);
  const featureByView = Object.freeze({ planner: 'planner', schoolBranding: 'custom_branding' });
  const operationRoles = {
    'classQr.present': ['TEACHER'],
    'classQr.monitor': ['SCHOOL_ADMIN'],
    'classQr.emergencyClose': ['SCHOOL_ADMIN'],
    'classAttendance.record': ['TEACHER'],
    'classroom.manage': ['TEACHER'],
    'officialBusiness.coverageRead': ['TEACHER', 'DEPARTMENT_HEAD', 'PRINCIPAL'],
    'sardo.monitor': ['SCHOOL_ADMIN', 'DEPARTMENT_HEAD'],
    'sardo.followup': ['DEPARTMENT_HEAD'],
    'planner.manageOwn': ['TEACHER', 'DEPARTMENT_HEAD'],
    'enrollment.manage': ['SCHOOL_ADMIN']
  };

  function destinationForRole(role) {
    if (!Object.prototype.hasOwnProperty.call(viewsByRole, role)) return null;
    return Object.prototype.hasOwnProperty.call(destinations, role) ? destinations[role] : '/portal.html';
  }

  function rolesForOperation(operation) {
    if (!Object.prototype.hasOwnProperty.call(operationRoles, operation)) throw new Error('Undeclared operation: ' + operation);
    return [...operationRoles[operation]];
  }

  function allowedViews(user, { features, offline = false } = {}) {
    if (!user || !Object.prototype.hasOwnProperty.call(viewsByRole, user.role)) return [];
    const designations = Array.isArray(user.teacherDesignations) ? user.teacherDesignations : [];
    const assignedTeacher = designations.includes('SUBJECT_TEACHER') || designations.includes('CLASS_ADVISER');
    return viewsByRole[user.role].filter(view => {
      if (featureByView[view] && features?.[featureByView[view]] === false) return false;
      if (offline && (user.role === 'SUPER_ADMIN' || (user.role === 'SCHOOL_ADMIN' && onlineAdminViews.has(view)))) return false;
      if (user.role !== 'TEACHER') return true;
      if (teachingAssignmentViews.has(view)) return assignedTeacher;
      if (view === 'sf9') return designations.includes('CLASS_ADVISER');
      return true;
    });
  }

  return Object.freeze({ allowedViews, destinationForRole, rolesForOperation });
});
