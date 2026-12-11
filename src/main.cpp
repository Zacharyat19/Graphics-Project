#include <glad/gl.h>
#include <GLFW/glfw3.h>

#include "camera.h"
#include "shader.h"

#include <glm/glm.hpp>
#include <glm/gtc/quaternion.hpp>
#include <glm/gtc/type_ptr.hpp>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <vector>

#include "stb_image_write.h"

constexpr const char* WindowTitle = "Ray Tracing Harmonic Functions";

static GLFWwindow *window;
static Camera camera; // orbit camera around its target

static ShaderProgram *raytrace_shader = nullptr; // quad.vert + raytrace.frag
static GLuint quad_vao = 0;                      // empty VAO used to draw the full-screen quad

static glm::vec2 mouse_pos;       // last mouse position, in window pixels
static bool needs_repaint = true; // redraw only when something changes

static float eta = 0.01f; // fixed-step marching step size (Up/Down arrows), sent as uEta
static int scene = 1;     // 1-3 spherical harmonics, 4-8 solid angle polygons (number keys), sent as uScene

// Range of eta for the Up/Down arrows
constexpr float MinEta = 0.00125f;
constexpr float MaxEta = 0.64f;

constexpr int FirstPolygonScene = 4;

// Printed when switching scenes (index by scene - 1)
constexpr const char* SceneNames[] =
{
	"y(x^2 - z^2), three planes",
	"Y_3^0, a plane and a cone",
	"Y_4^0, two nested cones",
	"nonplanar octagon",
	"flat quad",
	"bent quad",
	"saddle quad",
	"star"
};

// Which tracer to use (M key), sent as uMethod (values must match raytrace.frag)
enum class Method
{
	Harnack = 0,
	Fixed = 1,       // Original fixed-step marching
	FixedWrapped = 2 // Wraparound-aware fixed-step marching
};

static Method method = Method::Harnack;

// Printed by the M and S keys (index by Method)
constexpr const char* MethodNames[] = { "Harnack tracing", "Original fixed-step marching", "Wrapped fixed-step marching" };

// Which view the shader draws, sent as uDisplayMode (values must match raytrace.frag)
enum class DisplayMode
{
	Shaded = 0,
	Normals = 1,
	Heatmap = 2,
	StepCount = 3
};

static DisplayMode displayMode = DisplayMode::Shaded;

// Uniform locations in raytrace.frag, looked up once after load_shaders
struct UniformLocations
{
	GLint invViewProj;
	GLint eta;
	GLint method;
	GLint scene;
	GLint displayMode;
	GLint poly;
	GLint polyCount;
	GLint polyCenter;
	GLint polyEdge;
	GLint polyEdgeInvLengthSq;
	GLint bound;
	GLint radius;
};

static UniformLocations uniforms;

// C key (redraw every frame with vsync off, GPU time in the title)
static bool continuousRender = false;

// F12 key (save the next frame as a PNG)
static bool screenshotRequested = false;

// GPU time (ms) avg over last half second
static GLuint timerQuery = 0;
static double gpuTimeSum = 0.0;
static int gpuFrames = 0;
static double lastTitleUpdate = 0.0;

// Offscreen float target for step-count readback (S key, benchmarks). Fixed size so results don't depend on the window
constexpr int BenchWidth = 1280;
constexpr int BenchHeight = 720;

static GLuint benchFbo = 0;
static GLuint benchTexture = 0;

// Step counts from one step-count draw, over pixels inside the bounding sphere
struct StepStats
{
	long tracedPixels = 0;
	long hitPixels = 0;
	double averageSteps = 0.0;
	double averageHitSteps = 0.0;
	float p95Steps = 0.0f;
	float maxSteps = 0.0f;
};

// Benchmark run
constexpr int WarmupFrames = 5;
constexpr int TimedFrames = 50;

struct BenchConfig
{
	int scene;
	Method method;
	float eta;
};

// Closed loops for the polygon scenes 4-8. The shader renders the
// smooth surface spanning the current loop.
static std::vector<std::vector<glm::vec3>> polygons =
{
	// Scene 4: nonplanar octagon (authors' example), corners alternate between y = 0 and y = 1
	{{ 1, 0, 0}, { 0.707107f, 1, 0.707107f}, {0, 0, 1}, {-0.707107f, 1, 0.707107f},
	 {-1, 0, 0}, {-0.707107f, 1,-0.707107f}, {0, 0,-1}, { 0.707107f, 1,-0.707107f}},
	// Scene 5: flat quad in the plane y = 0 (sanity check: the surface must be flat)
	{{1, 0, 1}, {0, 0, -1}, {-1, 0, 1}, {0, 0, -0.5f}},
	// Scene 6: bent quad (the flat quad with its corners lifted slightly)
	{{1, 0.1f, 1}, {0, 0.2f, -1}, {-1, 0.1f, 1}, {0, 0, -0.5f}},
	// Scene 7: saddle quad (same height opposite corners, adjacent corners alternate)
	{{-1.0f, 0.6f, -1.0f}, {1.0f, -0.6f, -1.0f}, {1.0f, 0.6f, 1.0f}, {-1.0f, -0.6f, 1.0f}},
	// Scene 8: star (five outer and five inner corners, so several are concave)
	{{0.0000f, 0.5f, -1.2000f},{ 0.3233f, -0.3f, -0.4450f}, { 1.1413f,  0.5f, -0.3708f}, { 0.5231f, -0.3f,  0.1700f}, { 0.7053f,  0.5f,  0.9708f},
	{ 0.0000f, -0.3f,  0.5500f}, {-0.7053f,  0.5f,  0.9708f}, {-0.5231f, -0.3f,  0.1700f}, {-1.1413f,  0.5f, -0.3708f}, {-0.3233f, -0.3f, -0.4450f}},
};

// State for Ctrl + left-drag panning: where the camera was when the drag started
struct PanInfo
{
	bool enabled;
	glm::vec3 target;
	glm::vec3 right, up;
	glm::vec2 mouse_down_pos;
};

static PanInfo pan_info = { false, glm::vec3(0.0f), glm::vec3(0.0f), glm::vec3(0.0f), glm::vec2(0.0f) };

static void create_window_and_context();
static void load_shaders();
static void cacheUniformLocations();
static void initBenchTarget();
static void display();
static bool runBenchmarks(const char *path);
static void saveBenchmarkScreenshots(const char *dir);
static void cleanup();

static void on_resize(GLFWwindow *window, int width, int height);
static void on_key(GLFWwindow *window, int key, int scancode, int action, int mods);
static void on_mouse_button(GLFWwindow *window, int button, int action, int mods);
static void on_mouse_motion(GLFWwindow *window, double xpos, double ypos);
static void on_scroll(GLFWwindow *window, double xoffset, double yoffset);

int main(int argc, char **argv)
{
	if (!glfwInit())
	{
		printf("glfwInit failed\n");
		return 1;
	}

	create_window_and_context();
	load_shaders();
	cacheUniformLocations();

	// Core profile needs a VAO bound to draw, even with no vertex attributes.
	// The quad's corners are generated in quad.vert from gl_VertexID.
	glGenVertexArrays(1, &quad_vao);

	initBenchTarget();
	glGenQueries(1, &timerQuery);

	// Input callbacks
	glfwSetFramebufferSizeCallback(window, on_resize);
	glfwSetKeyCallback(window, on_key);
	glfwSetMouseButtonCallback(window, on_mouse_button);
	glfwSetCursorPosCallback(window, on_mouse_motion);
	glfwSetScrollCallback(window, on_scroll);

	camera.reset();

	int width, height;
	glfwGetFramebufferSize(window, &width, &height);
	camera.set_size(width, height);

	// --benchmark [file] (write benchmark results (default benchmarks.csv) and exit without showing the window)
	if (argc > 1 && strcmp(argv[1], "--benchmark") == 0)
	{
		const bool ok = runBenchmarks(argc > 2 ? argv[2] : "benchmarks.csv");
		cleanup();
		return ok ? 0 : 1;
	}

	// --screenshots [dir] (save every benchmark config in the shaded, normals and heatmap views (default working directory) and exit)
	if (argc > 1 && strcmp(argv[1], "--screenshots") == 0)
	{
		saveBenchmarkScreenshots(argc > 2 ? argv[2] : ".");
		cleanup();
		return 0;
	}

	glfwShowWindow(window);

	// Main loop: sleep until there is input and redraw only when needed, OR redraw every frame in continuous mode
	while (!glfwWindowShouldClose(window))
	{
		if (continuousRender || needs_repaint) { display(); }

		if (continuousRender) { glfwPollEvents(); }
		else { glfwWaitEvents(); }
	}

	cleanup();
	return 0;
}

// Frees GL objects and closes the window
static void cleanup()
{
	glDeleteQueries(1, &timerQuery);
	glDeleteVertexArrays(1, &quad_vao);
	glDeleteFramebuffers(1, &benchFbo);
	glDeleteTextures(1, &benchTexture);
	delete raytrace_shader;
	glfwTerminate();
}

// Opens an 800x600 window with an OpenGL 3.3 core context and loads the
// OpenGL functions with GLAD.
static void create_window_and_context()
{
	glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 3);
	glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 3);
	glfwWindowHint(GLFW_OPENGL_PROFILE, GLFW_OPENGL_CORE_PROFILE);
	glfwWindowHint(GLFW_OPENGL_FORWARD_COMPAT, GLFW_TRUE); // required on macOS
	glfwWindowHint(GLFW_VISIBLE, GLFW_FALSE);            // shown once setup is done

	window = glfwCreateWindow(800, 600, WindowTitle, nullptr, nullptr);
	if (!window)
	{
		const char *desc;
		glfwGetError(&desc);
		printf("Failed to create an OpenGL 3.3 window (%s).\n", desc);
		exit(1);
	}

	glfwMakeContextCurrent(window);
	if (!gladLoadGL((GLADloadfunc)glfwGetProcAddress))
	{
		printf("Failed to load OpenGL functions.\n");
		exit(1);
	}

	glfwSwapInterval(1); // vsync

	printf("OpenGL Renderer: %s\n", glGetString(GL_RENDERER));
	printf("OpenGL Version: %s\n", glGetString(GL_VERSION));
	printf("GLSL Version: %s\n", glGetString(GL_SHADING_LANGUAGE_VERSION));
}

// Compiles and links the ray tracing shader. The shader files are embedded in
// the executable at build time (see RESOURCES in CMakeLists.txt), so compile
// errors print in the terminal when the program starts.
static void load_shaders()
{
	raytrace_shader = new ShaderProgram();
	raytrace_shader->compile_and_attach(GL_VERTEX_SHADER, "shaders/quad.vert");
	raytrace_shader->compile_and_attach(GL_FRAGMENT_SHADER, "shaders/raytrace.frag");
	raytrace_shader->link();
}

// The names must match the uniforms in raytrace.frag
static void cacheUniformLocations()
{
	const GLuint id = raytrace_shader->id();

	uniforms.invViewProj = glGetUniformLocation(id, "uInvViewProj");
	uniforms.eta = glGetUniformLocation(id, "uEta");
	uniforms.method = glGetUniformLocation(id, "uMethod");
	uniforms.scene = glGetUniformLocation(id, "uScene");
	uniforms.displayMode = glGetUniformLocation(id, "uDisplayMode");
	uniforms.poly = glGetUniformLocation(id, "uPoly");
	uniforms.polyCount = glGetUniformLocation(id, "uPolyCount");
	uniforms.polyCenter = glGetUniformLocation(id, "uPolyCenter");
	uniforms.polyEdge = glGetUniformLocation(id, "uPolyEdge");
	uniforms.polyEdgeInvLengthSq = glGetUniformLocation(id, "uPolyEdgeInvLengthSq");
	uniforms.bound = glGetUniformLocation(id, "uBound");
	uniforms.radius = glGetUniformLocation(id, "uRadius");
}

// Marks the window to be redrawn on the next pass of the main loop
static void repaint()
{
	needs_repaint = true;
}

// Bounding sphere for ray clipping: the unit ball for the spherical harmonics
// (scenes 1-3), or a sphere around the current polygon's corners (scenes 4-8).
static void sceneBounds(glm::vec3 &center, float &radius)
{
	center = glm::vec3(0.0f);
	radius = 1.0f;
	if (scene < FirstPolygonScene) { return; }

	const std::vector<glm::vec3> &poly = polygons[scene - FirstPolygonScene];

	// Center: the average of the corners
	for (const auto &p : poly)
	{
		center += p;
	}

	center /= (float)poly.size();

	// Radius: the farthest corner from the center, plus padding. The spanning
	// surface stays inside the corners' convex hull, so it fits in this sphere.
	radius = 0.0f;
	for (const auto &p : poly)
	{
		float d = glm::length(p - center);
		if (d > radius)
		{
			radius = d;
		}
	}

	radius += 0.05f;
}

// For the B key and benchmarks (oblique view that fits the current scene's bounding sphere)
static void setBenchmarkCamera()
{
	glm::vec3 center;
	float radius;
	sceneBounds(center, radius);

	// Distance where the sphere fits the 54 degree vertical field of view (see Camera::validate)
	const float distance = 1.1f * radius / std::sin(glm::radians(27.0f));

	camera.reset();
	camera.set_target(center);
	camera.set_target_distance(distance);
	camera.set_orientation(glm::angleAxis(glm::radians(30.0f), glm::vec3(0.0f, 1.0f, 0.0f)) * glm::angleAxis(glm::radians(-35.0f), glm::vec3(1.0f, 0.0f, 0.0f)));
}

// Sets all uniforms and draws the full-screen quad to the bound framebuffer,
// so the fragment shader runs once per pixel
static void drawScene()
{
	raytrace_shader->use();

	// Uniforms must be set after use(). Locations are looked up once in cacheUniformLocations

	// Inverse view-projection matrix: lets the shader turn each pixel's screen
	// position back into a 3D ray (screen -> world).
	glm::mat4 inv_view_proj = glm::inverse(camera.projection() * camera.view());
	glUniformMatrix4fv(uniforms.invViewProj, 1, GL_FALSE, glm::value_ptr(inv_view_proj));

	glUniform1f(uniforms.eta, eta);                                   // fixed-step size
	glUniform1i(uniforms.method, static_cast<int>(method));           // which tracer to use
	glUniform1i(uniforms.scene, scene);                               // which function to render
	glUniform1i(uniforms.displayMode, static_cast<int>(displayMode)); // which view to draw

	// Bounding sphere for ray clipping (see sceneBounds)
	glm::vec3 bound;
	float radius;
	sceneBounds(bound, radius);

	if (scene >= FirstPolygonScene)
	{
		const std::vector<glm::vec3> &poly = polygons[scene - FirstPolygonScene];

		// The polygon's corners, sent as an array of vec3 (up to 16, see uPoly in raytrace.frag)
		glUniform3fv(uniforms.poly, (GLsizei)poly.size(), glm::value_ptr(poly[0]));
		glUniform1i(uniforms.polyCount, (int)poly.size());
		glUniform3fv(uniforms.polyCenter, 1, glm::value_ptr(bound)); // fan center for solidAngle (the average corner, see sceneBounds)

		// Precompute polygon edges and 1 / |edge|^2 for R(x)
		std::vector<glm::vec3> edges(poly.size());
		std::vector<float> edgeInvLengthSq(poly.size());

		for (size_t i = 0; i < poly.size(); i++)
		{
			edges[i] = poly[(i + 1) % poly.size()] - poly[i];
			edgeInvLengthSq[i] = 1.0f / glm::dot(edges[i], edges[i]);
		}

		glUniform3fv(uniforms.polyEdge, (GLsizei)edges.size(), glm::value_ptr(edges[0]));
		glUniform1fv(uniforms.polyEdgeInvLengthSq, (GLsizei)edgeInvLengthSq.size(), edgeInvLengthSq.data());
	}

	glUniform3fv(uniforms.bound, 1, glm::value_ptr(bound)); // bounding sphere center
	glUniform1f(uniforms.radius, radius);                   // bounding sphere radius

	// Full-screen quad: 4 vertices as a triangle strip (2 triangles)
	glBindVertexArray(quad_vao);
	glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
	raytrace_shader->done();
}

// Saves the bound framebuffer as a PNG in dir, named by (scene, method, eta, and display mode)
static bool saveScreenshot(const char *dir)
{
	const int width = camera.width();
	const int height = camera.height();

	std::vector<unsigned char> pixels(width * height * 3);

	glPixelStorei(GL_PACK_ALIGNMENT, 1);
	glReadPixels(0, 0, width, height, GL_RGB, GL_UNSIGNED_BYTE, pixels.data());

	char filename[256];
	snprintf(filename, sizeof(filename), "%s/screenshot_s%d_m%d_eta%.5f_d%d.png", dir, scene, static_cast<int>(method), eta, static_cast<int>(displayMode));

	// Flip to account for OpenGL's layout (rows start at the bottom)
	stbi_flip_vertically_on_write(1);
	if (!stbi_write_png(filename, width, height, 3, pixels.data(), width * 3))
	{
		printf("Couldn't save %s (does the folder exist?)\n", filename);
		return false;
	}

	printf("Saved %s\n", filename);
	return true;
}

// Draws one frame to the window
static void display()
{
	needs_repaint = false;

	glViewport(0, 0, camera.width(), camera.height());
	glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
	glClear(GL_COLOR_BUFFER_BIT);

	// Draw (timed)
	glBeginQuery(GL_TIME_ELAPSED, timerQuery);
	drawScene();
	glEndQuery(GL_TIME_ELAPSED);

	GLuint64 gpuTime = 0;
	glGetQueryObjectui64v(timerQuery, GL_QUERY_RESULT, &gpuTime);
	gpuTimeSum += gpuTime * 1e-6;
	gpuFrames++;

	// Avg GPU time in the title (updated every half second)
	const double now = glfwGetTime();
	if (continuousRender && now - lastTitleUpdate > 0.5)
	{
		char title[64];
		snprintf(title, sizeof(title), "%s | GPU %.2f ms", WindowTitle, gpuTimeSum / gpuFrames);
		glfwSetWindowTitle(window, title);

		gpuTimeSum = 0.0;
		gpuFrames = 0;
		lastTitleUpdate = now;
	}

	if (screenshotRequested)
	{
		saveScreenshot(".");
		screenshotRequested = false;
	}

	glfwSwapBuffers(window);
}

// Float color target, so step counts aren't clamped to 0-1
static void initBenchTarget()
{
	glGenTextures(1, &benchTexture);
	glBindTexture(GL_TEXTURE_2D, benchTexture);
	glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA32F, BenchWidth, BenchHeight, 0, GL_RGBA, GL_FLOAT, nullptr);
	glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
	glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
	glBindTexture(GL_TEXTURE_2D, 0);

	glGenFramebuffers(1, &benchFbo);
	glBindFramebuffer(GL_FRAMEBUFFER, benchFbo);
	glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, benchTexture, 0);

	if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE)
	{
		printf("Benchmark framebuffer incomplete\n");
	}

	glBindFramebuffer(GL_FRAMEBUFFER, 0);
}

// Draws in step-count mode to the bound float target and reads back (steps, hit, traced) per pixel.
// The caller binds benchFbo and sets the viewport and camera to the benchmark size
static StepStats measureSteps()
{
	const DisplayMode savedMode = displayMode;
	displayMode = DisplayMode::StepCount;
	drawScene();
	displayMode = savedMode;

	std::vector<float> pixels(BenchWidth * BenchHeight * 4);
	glReadPixels(0, 0, BenchWidth, BenchHeight, GL_RGBA, GL_FLOAT, pixels.data());

	StepStats stats;
	std::vector<float> tracedSteps; // Kept for the percentile
	tracedSteps.reserve(BenchWidth * BenchHeight);
	double stepSum = 0.0;
	double hitStepSum = 0.0;

	for (int i = 0; i < BenchWidth * BenchHeight; i++)
	{
		const float steps = pixels[4 * i];
		const bool hit = pixels[4 * i + 1] > 0.5f;
		const bool traced = pixels[4 * i + 2] > 0.5f;
		if (!traced) { continue; }

		tracedSteps.push_back(steps);
		stepSum += steps;
		stats.maxSteps = std::max(stats.maxSteps, steps);

		if (hit)
		{
			hitStepSum += steps;
			stats.hitPixels++;
		}
	}

	stats.tracedPixels = (long)tracedSteps.size();
	if (stats.tracedPixels == 0) { return stats; }

	stats.averageSteps = stepSum / stats.tracedPixels;
	if (stats.hitPixels > 0) { stats.averageHitSteps = hitStepSum / stats.hitPixels; }

	// 95th percentile
	const size_t p95Index = tracedSteps.size() * 95 / 100;
	std::nth_element(tracedSteps.begin(), tracedSteps.begin() + p95Index, tracedSteps.end());
	stats.p95Steps = tracedSteps[p95Index];

	return stats;
}

// S key: step counts for the current scene, method, eta and camera, rendered offscreen at the benchmark size
static void printStepStats()
{
	const int savedWidth = camera.width();
	const int savedHeight = camera.height();

	camera.set_size(BenchWidth, BenchHeight);
	glBindFramebuffer(GL_FRAMEBUFFER, benchFbo);
	glViewport(0, 0, BenchWidth, BenchHeight);

	const StepStats stats = measureSteps();

	glBindFramebuffer(GL_FRAMEBUFFER, 0);
	camera.set_size(savedWidth, savedHeight);

	const double hitPercent = stats.tracedPixels > 0 ? 100.0 * stats.hitPixels / stats.tracedPixels : 0.0;
	printf("Scene %d | %s | eta %.5f\n", scene, MethodNames[static_cast<int>(method)], eta);
	printf("  Steps: avg %.1f, avg on hits %.1f, p95 %.0f, max %.0f\n", stats.averageSteps, stats.averageHitSteps, stats.p95Steps, stats.maxSteps);
	printf("  Hits: %ld of %ld traced pixels (%.1f%%)\n", stats.hitPixels, stats.tracedPixels, hitPercent);
}

// Every scene with Harnack plus fixed-step at the specified etas
static std::vector<BenchConfig> makeBenchConfigs()
{
	const float etas[] = { 0.04f, 0.01f, 0.0025f };
	std::vector<BenchConfig> configs;

	for (int s = 1; s <= 8; s++)
	{
		// Polygons use the wraparound-aware marcher
		const Method fixedMethod = (s >= FirstPolygonScene) ? Method::FixedWrapped : Method::Fixed;

		configs.push_back({ s, Method::Harnack, 0.0f });
		for (const float e : etas) { configs.push_back({ s, fixedMethod, e }); }
	}

	return configs;
}

// Median GPU time (ms) of drawScene() into the bound target
static double measureMedianGpuMs()
{
	for (int i = 0; i < WarmupFrames; i++) { drawScene(); }

	std::vector<double> times;
	for (int i = 0; i < TimedFrames; i++)
	{
		glBeginQuery(GL_TIME_ELAPSED, timerQuery);
		drawScene();
		glEndQuery(GL_TIME_ELAPSED);

		GLuint64 elapsedNs = 0;
		glGetQueryObjectui64v(timerQuery, GL_QUERY_RESULT, &elapsedNs);
		times.push_back(elapsedNs * 1e-6);
	}

	std::nth_element(times.begin(), times.begin() + TimedFrames / 2, times.end());
	return times[TimedFrames / 2];
}

// Renders every config offscreen with the benchmark camera and writes one CSV row each
static bool runBenchmarks(const char *path)
{
	std::ofstream csv(path);
	if (!csv)
	{
		printf("Couldn't open %s\n", path);
		return false;
	}

	csv << "scene,method,eta,gpu_ms_median,avg_steps,avg_steps_hit,p95_steps,max_steps,hit_percent\n";

	// Offscreen at the benchmark size
	camera.set_size(BenchWidth, BenchHeight);
	glBindFramebuffer(GL_FRAMEBUFFER, benchFbo);
	glViewport(0, 0, BenchWidth, BenchHeight);

	for (const BenchConfig &config : makeBenchConfigs())
	{
		scene = config.scene;
		method = config.method;
		eta = config.eta;

		setBenchmarkCamera();

		const double gpuMs = measureMedianGpuMs();
		const StepStats stats = measureSteps();
		const double hitPercent = stats.tracedPixels > 0 ? 100.0 * stats.hitPixels / stats.tracedPixels : 0.0;

		csv << config.scene << ',' << static_cast<int>(config.method) << ',' << config.eta << ',' << gpuMs << ','
			<< stats.averageSteps << ',' << stats.averageHitSteps << ',' << stats.p95Steps << ','
			<< stats.maxSteps << ',' << hitPercent << '\n';

		printf("Scene %d, method %d, eta %g: %.3f ms, avg %.1f steps\n", config.scene, static_cast<int>(config.method), config.eta, gpuMs, stats.averageSteps);
	}

	printf("Wrote %s\n", path);
	return true;
}

// Renders every benchmark config offscreen with the benchmark camera in the shaded, normals and heatmap views,
// and saves each as a PNG in dir (which must already exist). Also does the original fixed-step marcher on the polygons.
static void saveBenchmarkScreenshots(const char *dir)
{
	// Offscreen at the benchmark size
	camera.set_size(BenchWidth, BenchHeight);
	glBindFramebuffer(GL_FRAMEBUFFER, benchFbo);
	glViewport(0, 0, BenchWidth, BenchHeight);

	const DisplayMode modes[] = { DisplayMode::Shaded, DisplayMode::Normals, DisplayMode::Heatmap };

	// Original fixed-step marcher on the polygons too
	std::vector<BenchConfig> configs = makeBenchConfigs();
	for (const BenchConfig &config : makeBenchConfigs())
	{
		if (config.method == Method::FixedWrapped) { configs.push_back({ config.scene, Method::Fixed, config.eta }); }
	}

	for (const BenchConfig &config : configs)
	{
		scene = config.scene;
		method = config.method;
		eta = config.eta;

		setBenchmarkCamera();

		for (const DisplayMode mode : modes)
		{
			displayMode = mode;
			drawScene();
			if (!saveScreenshot(dir)) { return; }
		}
	}
}

// Window resized: update the camera's aspect ratio and redraw
static void on_resize(GLFWwindow *window, int width, int height)
{
	camera.set_size(width, height);
	repaint();
}

// Keyboard controls (see README for the full list)
static void on_key(GLFWwindow *window, int key, int scancode, int action, int mods)
{
	// React once per key press, not while the key is held
	if (action != GLFW_PRESS) { return; }

	switch (key)
	{
	default:
		break;
	case GLFW_KEY_ESCAPE: // quit
		glfwSetWindowShouldClose(window, GLFW_TRUE);
		break;
	case GLFW_KEY_R: // reset the camera
		camera.reset();
		repaint();
		break;
	case GLFW_KEY_P: // switch between perspective and orthographic
		camera.set_type(camera.type() == Camera::ORTHOGRAPHIC ? Camera::PERSPECTIVE : Camera::ORTHOGRAPHIC);
		repaint();
		break;
	case GLFW_KEY_M: // cycle Harnack tracing, fixed-step marching and wrapped fixed-step marching
		method = static_cast<Method>((static_cast<int>(method) + 1) % 3);
		printf("%s\n", MethodNames[static_cast<int>(method)]);
		repaint();
		break;
	case GLFW_KEY_C: // toggle continuous rendering (vsync off, redraw every frame)
		continuousRender = !continuousRender;
		glfwSwapInterval(continuousRender ? 0 : 1);
		gpuTimeSum = 0.0;
		gpuFrames = 0;
		if (!continuousRender) { glfwSetWindowTitle(window, WindowTitle); }
		printf("Continuous rendering: %s\n", continuousRender ? "ON" : "OFF");
		repaint();
		break;
	case GLFW_KEY_B: // benchmark camera for the current scene
		setBenchmarkCamera();
		repaint();
		break;
	case GLFW_KEY_F12: // save the next frame as a PNG
		screenshotRequested = true;
		repaint();
		break;
	case GLFW_KEY_S: // print step-count stats for the current view
		printStepStats();
		break;
	case GLFW_KEY_H: // toggle step-count heatmap
		displayMode = (displayMode == DisplayMode::Heatmap) ? DisplayMode::Shaded : DisplayMode::Heatmap;
		printf("Heatmap: %s\n", displayMode == DisplayMode::Heatmap ? "ON" : "OFF");
		repaint();
		break;
	case GLFW_KEY_N: // switch normal vector display mode
		displayMode = (displayMode == DisplayMode::Normals) ? DisplayMode::Shaded : DisplayMode::Normals;
		printf("Normal visualization: %s\n", displayMode == DisplayMode::Normals ? "ON" : "OFF");
		repaint();
		break;
	case GLFW_KEY_UP: // double eta (faster, but rays can skip thin surfaces)
		if (eta * 2.0f <= MaxEta)
		{
			eta = eta * 2.0f;
			repaint();
		}
		break;
	case GLFW_KEY_DOWN: // halve eta (slower, more accurate)
		if (eta / 2.0f >= MinEta)
		{
			eta = eta / 2.0f;
			repaint();
		}
		break;
	case GLFW_KEY_1: // scenes 1-8 (see SceneNames)
	case GLFW_KEY_2:
	case GLFW_KEY_3:
	case GLFW_KEY_4:
	case GLFW_KEY_5:
	case GLFW_KEY_6:
	case GLFW_KEY_7:
	case GLFW_KEY_8:
		scene = key - GLFW_KEY_0;
		printf("Scene %d: %s\n", scene, SceneNames[scene - 1]);
		repaint();
		break;
	}
}

// Ctrl + left-click starts panning; releasing the button stops it
static void on_mouse_button(GLFWwindow *window, int button, int action, int mods)
{
	if (button != GLFW_MOUSE_BUTTON_1) { return; }

	if (action == GLFW_PRESS && (mods & GLFW_MOD_CONTROL))
	{
		pan_info.enabled = true;
		pan_info.target = camera.target();
		pan_info.right = camera.right();
		pan_info.up = camera.up();
		pan_info.mouse_down_pos = mouse_pos;
	}
	else if (action == GLFW_RELEASE)
	{
		pan_info.enabled = false;
	}
}

// Mouse moved: pan if Ctrl-dragging, otherwise rotate (trackball) while the left button is down
static void on_mouse_motion(GLFWwindow *window, double xpos, double ypos)
{
	const glm::vec2 new_pos(static_cast<float>(xpos), static_cast<float>(ypos));
	const glm::vec2 old_pos = mouse_pos;
	mouse_pos = new_pos;

	if (pan_info.enabled)
	{
		// Window size, not framebuffer size, because mouse positions are in window coordinates
		int width, height;
		glfwGetWindowSize(window, &width, &height);

		// Move the orbit target in the camera's right/up plane, scaled so the
		// scene follows the mouse at the current zoom level
		glm::vec2 delta = mouse_pos - pan_info.mouse_down_pos;
		glm::vec2 local = delta / glm::vec2(-width, height);
		local *= (camera.type() == Camera::ORTHOGRAPHIC) ? camera.orthographic_scale() : camera.target_distance();

		camera.set_target(pan_info.target + pan_info.right * local.x + pan_info.up * local.y);
		repaint();
	}
	else if (glfwGetMouseButton(window, GLFW_MOUSE_BUTTON_1) == GLFW_PRESS)
	{
		camera.trackball(old_pos, new_pos);
		repaint();
	}
}

// Scroll: zoom by moving the camera closer to / farther from the target
static void on_scroll(GLFWwindow *window, double xoffset, double yoffset)
{
	if (!std::isnormal(yoffset)) { return; }

	// Scroll up zooms in, scroll down zooms out, by 12.5% per notch
	const float factor = (yoffset > 0.0) ? 1.0f / 1.125f : 1.125f;

	if (camera.type() == Camera::ORTHOGRAPHIC) { camera.set_orthographic_scale(camera.orthographic_scale() * factor); }
	camera.set_target_distance(camera.target_distance() * factor);

	repaint();
}
