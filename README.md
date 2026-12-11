# Ray Tracing Harmonic Functions

Intro to Computer Graphics final project by Zachary Taylor, Aubrey Koch and Yu-Cheng Liu.

This project implements **Harnack tracing** from *Ray Tracing Harmonic Functions* (Gillespie, Yang, Botsch, Crane, SIGGRAPH 2024) in C++ and OpenGL, and compares it against fixed-step ray marching. All ray tracing runs in a GLSL fragment shader drawn on a full-screen quad: no mesh is ever built. Each surface is defined by a function `f(x)` and rendered directly as one of its level sets.

## Features

- **Eight scenes**, chosen with the number keys:
  - **Spherical harmonics (keys 1–3):** each renders the level `f = 0` inside the unit ball.

    | Key | Function | Surface |
    | --- | --- | --- |
    | 1 | `y(x² − z²)` (paper Eq. 8) | three planes crossing at the center |
    | 2 | `z(2z² − 3x² − 3y²)` (`Y₃⁰`) | a plane and a cone |
    | 3 | `35z⁴ − 30z²r² + 3r⁴` (`Y₄⁰`) | two nested cones |

  - **Nonplanar polygons (keys 4–8):** each renders the smooth surface spanning a closed loop: the 2π level set of the loop's solid angle.

    | Key | Polygon | Surface |
    | --- | --- | --- |
    | 4 | nonplanar octagon (the authors' example), corners alternating between `y = 0` and `y = 1` | a curved, crown-shaped sheet |
    | 5 | flat quad (an arrowhead in the plane `y = 0`) | flat: a check that the method is correct |
    | 6 | bent quad (the same arrowhead with its corners lifted slightly) | a gently curved sheet |
    | 7 | saddle quad (adjacent corners alternate in height) | a curved saddle |
    | 8 | ten-corner star (five outer and five inner corners) | a sheet with several curved regions |

- **Three tracing methods**, cycled with **M**:
  - **Harnack tracing:** the paper's Algorithm 1 for the spherical harmonics and Algorithm 2 for the polygons' angle-valued solid angle. Every step is the largest distance guaranteed not to cross the surface, so it never skips one.
  - **Fixed-step ray marching** (the baseline): steps by a fixed size `eta` until the ray crosses a target level, then refines the hit with bisection.
  - **Wrapped fixed-step ray marching:** fixed-step marching that handles the solid angle's 4π wraparound on the polygons, so it avoids the original marcher's false surfaces.
- **Three views:** shaded (Lambert + ambient, lit from both sides), surface normals as RGB colors (**N**), and a step-count heatmap (**H**).
- **Measurements:** GPU time from timer queries, per-pixel step counts, and command-line modes that write benchmark results to a CSV file and save screenshots of every scene and method.
- **Orbit camera:** drag to rotate, Ctrl-drag to pan, scroll to zoom, plus a preset view (**B**) that fits the current scene.

## How it works

The C++ program draws a single quad that covers the window, so the fragment shader runs once for every pixel. For each pixel, `shaders/raytrace.frag`:

1. **Builds a ray.** The pixel's screen position is unprojected through the inverse view-projection matrix at the near and far planes, giving the ray's origin and direction.
2. **Clips the ray to a bounding sphere.** Solving `|origin + t·dir − center| = radius` gives where the ray enters (`tMin`) and leaves (`tMax`) the sphere. The spherical harmonics use the unit ball. For a polygon, the C++ side computes a sphere around its corners: centered on their average, with the farthest corner's distance plus a little padding as the radius. The spanning surface always stays inside the corners' convex hull, so it fits. Rays that miss the sphere are drawn black.
3. **Finds where the ray hits the surface**, using the selected method:
   - **Harnack tracing:** at each point, Harnack's inequality gives a step size `rho` that cannot cross the surface. It uses `R(x)`, how far from `x` the bound holds, and `c()`, a lower bound on `f` in that region. Steps get smaller near the surface, and the ray stops when it is about `EPSILON` (0.001) away from it: `|f − target| ≤ EPSILON · |∇f|`.
     - **Spherical harmonics (Algorithm 1):** the target is `f = 0`, with `R(x) = 1.25 − |x|`. Each scene has its own bound `c()`: the function's minimum over the unit ball (from the paper's supplement) times `1.25^degree`.
     - **Polygons (Algorithm 2):** `f` is the solid angle of the loop, computed by splitting the polygon into a fan of triangles around its average corner and adding up their solid angles (paper Eq. 10). The solid angle wraps around every 4π, so the surface is every level `2π + 4πk`, and each step stays safe from both the nearest level below `f` and the nearest level above it. `R(x)` is the distance to the loop, and `c() = −4π`. A ray that comes within `EPSILON` of the loop counts as a hit, since every level set meets there.
     - **Polygon optimizations:** Harnack tracing only needs the solid angle modulo 4π, so it multiplies the triangles' `atan2` arguments together as complex numbers and takes a single `atan2` at the end, following the authors' implementation. Harnack's inequality also bounds the gradient (`|∇f| ≤ 3 (f − c) / R`), so `∇f` is only computed on steps where the stopping test can pass.
   - **Fixed-step marching:** steps by `eta` until the ray crosses a target level between two samples: a sign change of `f` for the spherical harmonics, or for the polygons, a change in which band between levels `2π + 4πk` the value is in. Bisection (8 halvings) then narrows down the exact hit.
   - **Wrapped fixed-step marching:** on the polygons, wraps the difference between `f` and the target level into `[−2π, 2π)`. It looks for sign changes while rejecting the large jumps caused by the wraparound, refines the hit with bisection (16 halvings) and keeps it only if the wrapped difference and the gradient confirm the point is on the surface. On scenes 1–3 it is the same as the original fixed-step marcher.
4. **Shades the hit.** The gradient of `f` at the hit point gives the surface normal: the exact derivatives of the polynomials for the spherical harmonics, and the exact Biot–Savart formula for the polygons (paper Eq. 11), since finite differences break at the solid angle's 4π jumps. The Biot–Savart formula is written in an equivalent form that avoids dividing by zero near the polygon's corners and edges. The normal is flipped to face the camera, so surfaces are lit from both sides. Brightness is `0.3` ambient plus `0.7` times how directly the normal faces a fixed light (`max(dot(n, l), 0)`). The normals view shows the normal as a color (`0.5 · n + 0.5`) before it is flipped.

Harnack tracing requires `f` to be harmonic (its second derivatives sum to zero). The spherical harmonics are harmonic everywhere, and the solid angle is harmonic everywhere except on the loop itself.

Every method stops a ray after 8192 steps and counts it as a miss.

## Measuring performance

- **GPU time:** a timer query measures how long the GPU spends drawing each frame. Press **C** for continuous rendering, which shows the average over the last half second in the window title.
- **Step counts:** every tracer counts its steps per pixel. **S** prints statistics for the current view (average, average on hits, 95th percentile, maximum, and the percentage of traced pixels that hit), and **H** shows them as a heatmap. Statistics are rendered offscreen at 1280×720, so they don't depend on the window size.
- **Steps are not equal work.** A Harnack step evaluates `f`, `R`, `c` and the gradient (on the polygons, the gradient only when a hit is possible), while a fixed-step step evaluates `f` once, and fixed-step's bisection steps are not counted. Use GPU time to compare speed.

## Known limitations

- **Harnack tracing slows down where the gradient is zero.** On scene 1, the gradient vanishes along the lines where the planes cross, so the stopping test there becomes very strict and nearby rays take many tiny steps. Rays that stay close to a surface without reaching it (grazing rays, and rays passing near a polygon's edges) are also expensive. Rays that reach the 8192-step cap are drawn as misses.
- **Fixed-step marching can skip surfaces.** If a ray crosses a surface twice within one step, the two crossings cancel and both are missed. Larger `eta` misses more.
- **The original fixed-step marcher fails on the polygons:**
  - **False surfaces:** the solid angle jumps by 4π across the fan of triangles used to compute it. The jump looks like a level crossing, so the marcher draws the fan as if it were a surface (visible on scenes 4 and 6).
  - **A missing flat quad:** on scene 5, the surface sits exactly on that jump, so the values on either side fall in the same band and no crossing is detected.

  Harnack tracing's Algorithm 2 has neither problem. Wrapped fixed-step marching avoids both, but can still miss surfaces when `eta` is too large.

## Building

You need CMake and a C++ compiler. GLFW, GLM, GLAD and stb_image_write are included in the repo.

```bash
mkdir build
cd build
cmake ..
```

- **Linux / macOS:** run `make` in the `build` directory. Some Linux distributions need extra packages for GLFW; CMake lists them during the step above.
- **Windows:** open the generated Visual Studio solution (`.sln` or `.slnx`) in `build`, right-click `learnply2` in Solution Explorer and choose **Build**. On laptops with two GPUs, the program asks to run on the dedicated one.

Shaders are embedded in the executable when the project is configured. If you add a shader, add it to `RESOURCES` in `CMakeLists.txt` and re-run `cmake ..`. If you add a source file, add it to `add_executable` in the same file.

## Running

From the `build` directory:

```bash
./learnply2
```

In Visual Studio, right-click `learnply2`, choose **Set as Startup Project**, then press F5.

The program needs OpenGL 3.3 or newer. It opens a window showing scene 1, ray traced with Harnack tracing. Shader compile errors are printed in the terminal at startup.

### Controls

| Input | Action |
| --- | --- |
| Left-drag | rotate the camera |
| Ctrl + left-drag | pan |
| Scroll | zoom |
| **1–3** | spherical harmonic scenes |
| **4–8** | polygon scenes |
| **M** | cycle Harnack tracing (the default), original fixed-step marching and wrapped fixed-step marching |
| **Up / Down** | double / halve the fixed step size `eta` (starts at 0.01, range 0.00125 to 0.64). Only affects fixed-step marching. |
| **N** | toggle the surface normals view |
| **H** | toggle the step-count heatmap (viridis colors on a log scale from 0 to 8192 steps, with a legend on the right edge marked at 1, 10, 100 and 1000) |
| **S** | print step-count statistics for the current view |
| **C** | toggle continuous rendering (redraws every frame with vsync off, with the average GPU time in the title) |
| **B** | benchmark camera: an oblique view that fits the current scene (the default camera sees the plane `y = 0` edge-on) |
| **P** | switch between perspective and orthographic |
| **R** | reset the camera |
| **F12** | save the next frame as a PNG in the working directory |
| **Esc** | quit |

Screenshots are named `screenshot_s<scene>_m<method>_eta<eta>_d<view>.png`, where the method is 0 (Harnack), 1 (fixed-step) or 2 (wrapped fixed-step), and the view is 0 (shaded), 1 (normals) or 2 (heatmap).

### Command-line options

Both options render offscreen at 1280×720 with the benchmark camera (**B**) and exit without opening a window.

- **`./learnply2 --benchmark [file]`** renders every scene with Harnack tracing, and with fixed-step marching at `eta` 0.04, 0.01 and 0.0025 (wrapped fixed-step on the polygons). It writes one row per run to a CSV file (default `benchmarks.csv`) with the columns `scene, method, eta, gpu_ms_median, avg_steps, avg_steps_hit, p95_steps, max_steps, hit_percent`. GPU time is the median of 50 draws, after 5 warm-up draws. Harnack rows have `eta` 0, since it does not use a step size.
- **`./learnply2 --screenshots [dir]`** saves the same runs, plus the original fixed-step marcher on scenes 4–8 to show its false surfaces, in the shaded, normals and heatmap views. Files use the screenshot naming above and go in `dir` (default: the working directory), which must already exist.

## References and credits

- Mark Gillespie, Denise Yang, Mario Botsch, Keenan Crane. "Ray Tracing Harmonic Functions." *ACM Transactions on Graphics* 43(4), Article 99 (SIGGRAPH 2024). https://doi.org/10.1145/3658201
  - Scene 1 is the paper's Eq. 8. The solid angle (Eq. 10), its Biot–Savart gradient (Eq. 11) and Algorithms 1 and 2 follow the paper.
  - Scenes 2 and 3 and their lower bounds come from the paper's supplemental material, which lists the spherical harmonics as polynomials with their minimum values.
  - The octagon in scene 4 is an example from the authors' shaders, and the single-`atan2` solid angle used by Harnack tracing follows their implementation.
- The base code is from our course homework (HW4): the window setup, orbit camera, shader loading and resource embedding.
- Libraries: [GLFW](https://www.glfw.org/) (windows and input), [GLM](https://github.com/g-truc/glm) (math), [GLAD](https://github.com/Dav1dde/glad) (OpenGL loader) and [stb_image_write](https://github.com/nothings/stb) (PNG screenshots).
