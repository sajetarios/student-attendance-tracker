'use strict';
// Existing prescribed office hours: employee override takes precedence over a
// complete, authorized school-wide default. Never use class-period times.
const {validHours}=require('./form48-calculations');
function isConfiguredSchedule(value){
 if(!value||!Array.isArray(value.workdays)||!value.workdays.length||value.workdays.length>7||
  new Set(value.workdays).size!==value.workdays.length||
  !value.workdays.every(day=>Number.isInteger(day)&&day>=0&&day<=6))return false;
 return (!value.workdays.some(day=>day!==6)||validHours(value.regularHours))&&
  (!value.workdays.includes(6)||validHours(value.saturdayHours));
}
function effectiveStaffSchedule(employeeSchedule,schoolDefaults){
 if(employeeSchedule)return isConfiguredSchedule(employeeSchedule)
  ?{schedule:employeeSchedule,source:'EMPLOYEE'}:{schedule:null,source:'INVALID_EMPLOYEE'};
 if(isConfiguredSchedule(schoolDefaults))return {schedule:schoolDefaults,source:'SCHOOL'};
 return {schedule:null,source:'UNCONFIGURED'};
}
function evaluateGateSchedule(schedule,weekday,calendar=[],memoranda=[]){
 const exception=calendar[0]?.exception_type;
 if(calendar.length&&(!exception||exception==='CLOSED'))return {reason:'CALENDAR_EXCEPTION'};
 if(!schedule)return {reason:'SCHEDULE_UNAVAILABLE'};
 if(exception!=='OPEN'&&!schedule.workdays.includes(weekday))return {reason:'NOT_SCHEDULED_WORKDAY'};
 if(memoranda.length>1)return {reason:'CONFLICTING_DTR_MEMORANDA'};
 if(exception==='SHORTENED_DAY'&&!memoranda.length)return {reason:'SCHEDULE_UNAVAILABLE'};
 const hours=memoranda.length?memoranda[0].hours:weekday===6?schedule.saturdayHours:schedule.regularHours;
 return validHours(hours)?{hours,memoApplied:memoranda.length===1}:{reason:'SCHEDULE_UNAVAILABLE'};
}
module.exports={isConfiguredSchedule,effectiveStaffSchedule,evaluateGateSchedule};
