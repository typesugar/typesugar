// Prints instructions, cycles, CPU ms (user, system) and peak footprint of processes, as JSON. usage: rusage <pid>...
#include <libproc.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
int main(int n, char **a) { mach_timebase_info_data_t t; mach_timebase_info(&t); printf("[");
  for (int i = 1; i < n; i++) { struct rusage_info_v4 r; if (proc_pid_rusage(atoi(a[i]), RUSAGE_INFO_V4, (rusage_info_t *)&r)) continue; double f = (double)t.numer / t.denom / 1e6;
    printf("%s{\"instr\":%llu,\"cycles\":%llu,\"user\":%.1f,\"sys\":%.1f,\"peakMb\":%.0f}", i > 1 ? "," : "", r.ri_instructions, r.ri_cycles, r.ri_user_time * f, r.ri_system_time * f, r.ri_lifetime_max_phys_footprint / 1048576.0); }
  printf("]\n"); }
